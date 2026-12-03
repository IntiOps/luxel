// Writes dist/: static pages and their scripts, plus the shared stylesheets. Nothing user-specific
// is in the HTML: the scripts fetch the CSRF token and the data after load. Files are overwritten
// in place.
//   - login and secure-transfer (Scenario A): rendered by the shared Scenario A renderer (same
//     markup as React's SecureTransferView); script /static/app.js.
//   - dashboard and transactions (Scenarios B and C, Sprint 8): shells rendered by the shared ledger
//     renderer (examples/shared/ledger/render.mjs) with no data; /static/ledger.js fills them from
//     the JSON API. Stylesheets: the shared one, then examples/shared/ledger/ledger.css.
//
// `node build.mjs --css-control` writes the Sprint 7 control variant 04-vanilla-css instead
// (ADR-023): dist-css/, the same pages and scripts, with each page's CSS pruned to what that page
// can show (its HTML and its script, which adds the notices and the spinner, or the ledger's rows,
// badges and bars) and inlined when it is at most 4 096 B. The CSP hash of each inline style is
// served by routes-css.mjs.
//
// Early flush (Sprint 8, Step 2): nothing to do here. These documents are static files with no
// user data, served whole from memory (precompressed) by the shared server; the data arrives from
// the JSON API after the script runs, so there is no server-side wait to send a head ahead of.
import { copyFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DEFAULT_SORT } from '../shared/ledger/catalog.mjs';
import { LOADING, renderDashboardMain, renderTransactionsMain } from '../shared/ledger/render.mjs';
import { renderDocument, renderLoginBody, renderSecureTransferCard, SHARED_STYLESHEET } from '../shared/scenario-a/render.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const control = process.argv.includes('--css-control');
const dist = join(here, control ? 'dist-css' : 'dist');
for (const dir of ['login', 'secure-transfer', 'dashboard', 'transactions', 'static']) mkdirSync(join(dist, dir), { recursive: true });

const script = '<script type="module" src="/static/app.js"></script>';
const ledgerScript = '<script type="module" src="/static/ledger.js"></script>';
const LEDGER_STYLESHEETS = `${SHARED_STYLESHEET}<link rel="stylesheet" href="/static/ledger.css">`;
const stylesheet = join(here, '..', 'shared', 'app-template', 'src', 'styles.css');
const ledgerStylesheet = join(here, '..', 'shared', 'ledger', 'ledger.css');
const appScript = join(here, 'src', 'app.js');
const ledgerJs = join(here, 'src', 'ledger.js');

/** @type {Record<string, { render: (css?: string) => string, stylesheets: string[], script: string }>} */
const pages = {
  login: {
    render: (css) => renderDocument({ title: 'Iniciar sesión · Baseline 4 (Vanilla)', variant: '04-vanilla', body: renderLoginBody({ csrfToken: '' }), scripts: script, stylesheet: css }),
    stylesheets: [stylesheet],
    script: appScript,
  },
  'secure-transfer': {
    render: (css) =>
      renderDocument({
        title: 'Transferencia Segura · Baseline 4 (Vanilla)',
        variant: '04-vanilla',
        body: `<main class="scenario-a">${renderSecureTransferCard({ balanceText: '…' })}</main>`,
        scripts: script,
        stylesheet: css,
      }),
    stylesheets: [stylesheet],
    script: appScript,
  },
  dashboard: {
    render: (css = LEDGER_STYLESHEETS) =>
      renderDocument({ title: 'Panel · Baseline 4 (Vanilla)', variant: '04-vanilla', body: renderDashboardMain({ body: LOADING }), scripts: ledgerScript, stylesheet: css }),
    stylesheets: [stylesheet, ledgerStylesheet],
    script: ledgerJs,
  },
  transactions: {
    render: (css = LEDGER_STYLESHEETS) =>
      renderDocument({
        title: 'Movimientos · Baseline 4 (Vanilla)',
        variant: '04-vanilla',
        body: renderTransactionsMain({ filters: { q: '', category: '', sort: DEFAULT_SORT }, results: LOADING }),
        scripts: ledgerScript,
        stylesheet: css,
      }),
    stylesheets: [stylesheet, ledgerStylesheet],
    script: ledgerJs,
  },
};

if (!control) {
  for (const [name, page] of Object.entries(pages)) writeFileSync(join(dist, name, 'index.html'), page.render());
  copyFileSync(stylesheet, join(dist, 'static', 'styles.css'));
  copyFileSync(ledgerStylesheet, join(dist, 'static', 'ledger.css'));
  copyFileSync(appScript, join(dist, 'static', 'app.js'));
  copyFileSync(ledgerJs, join(dist, 'static', 'ledger.js'));
  console.log('04-vanilla: built dist/ (login, secure-transfer, dashboard, transactions, static/)');
} else {
  const { prunePageCss, writePageCss } = await import('../shared/css-control/prune.mjs');
  const { stylesheetTag, writeDocumentHeaders } = await import('../shared/css-control/csp.mjs');
  // Sprint 8: the ledger pages are pruned against what each one can show (its shell and the DOM
  // ledger.js builds in it, in every state: examples/shared/ledger/css-content.mjs), read by kind
  // (prune.mjs structuredHtml), not against ledger.js's source, which names both pages' classes.
  // ledger.js builds the DOM render.mjs writes; the check below fails the build if it can set a
  // class that no state shows.
  const { assertClassesCovered, dashboardStates, transactionsStates } = await import('../shared/ledger/css-content.mjs');
  const states = { dashboard: dashboardStates(), transactions: transactionsStates() };
  assertClassesCovered({ sources: [ledgerJs], html: `${states.dashboard}\n${states.transactions}`, label: '04-vanilla-css' });
  const pruned = {};
  for (const [name, page] of Object.entries(pages)) {
    pruned[name] = Object.hasOwn(states, name)
      ? await prunePageCss({ stylesheets: page.stylesheets, content: [{ raw: `${page.render()}\n${states[name]}`, extension: 'html' }], structured: true })
      : await prunePageCss({ stylesheets: page.stylesheets, content: [{ raw: page.render(), extension: 'html' }, page.script] });
  }
  const records = writePageCss({ example: here, dist, pages: pruned });
  for (const [name, page] of Object.entries(pages)) writeFileSync(join(dist, name, 'index.html'), page.render(stylesheetTag(records[name])));
  copyFileSync(appScript, join(dist, 'static', 'app.js'));
  copyFileSync(ledgerJs, join(dist, 'static', 'ledger.js'));
  writeDocumentHeaders(dist);
  const sizes = Object.entries(records).map(([name, r]) => `${name} ${r.bytes} B ${r.inline ? 'inline' : 'linked'}`);
  console.log(`04-vanilla-css: built dist-css/ (${sizes.join(', ')})`);
}
