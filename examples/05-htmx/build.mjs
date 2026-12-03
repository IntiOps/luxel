// 05-htmx renders its pages per request (server/routes.mjs); the build only
// collects the static files: the shared stylesheets and htmx itself.
//
// `node build.mjs --css-control` builds the Sprint 7 control variant 05-htmx-css instead
// (ADR-023): dist-css/static (htmx and the network-error script) and dist-css.json, the CSS of each
// page pruned to what it can show, which server/routes-css.mjs inlines (at most 4 096 B) with its
// hash in the page's CSP. The content each page is pruned against:
//   - its HTML in every state it can show, rendered by the same functions the routes use (the
//     login form with its error; the transfer card idle, with an error and with a success notice,
//     and its busy label; the device panel and every fragment it can receive);
//   - server/routes.mjs, which composes those pages (wrappers such as <main class="scenario-a">);
//   - src/network-errors.js, which adds the error notice when a request gets no answer;
//   - safelist `htmx-request` (secure-transfer and device-panel, the pages that load htmx): htmx adds
//     it to the form (or the hx-indicator) while a request is in flight, and styles.css uses it for
//     the busy state. It is not in any of the content above.
// Sprint 8: dashboard and transactions (Scenarios B and C) are pruned from styles.css + ledger.css
// (the order the original links them) against their own pages and fragments in every state
// (examples/shared/ledger/css-content.mjs, with the same hx-* attributes ledger-routes.mjs writes),
// read by kind (element, class, attribute: prune.mjs structuredHtml, the vocabulary Luxel's
// compiler uses), plus the `htmx-request` safelist. ledger-routes.mjs sets no class of its own.
import { copyFileSync, mkdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const require = createRequire(import.meta.url);
const control = process.argv.includes('--css-control');
const dist = join(here, control ? 'dist-css' : 'dist', 'static');
mkdirSync(dist, { recursive: true });
const styles = join(here, '..', 'shared', 'app-template', 'src', 'styles.css');
const devices = join(here, '..', 'shared', 'device-panel', 'devices.css');
const htmx = join(dirname(require.resolve('htmx.org/package.json')), 'dist', 'htmx.min.js');
const networkErrors = join(here, 'src', 'network-errors.js');
const ledger = join(here, '..', 'shared', 'ledger', 'ledger.css');

if (!control) {
  copyFileSync(styles, join(dist, 'styles.css'));
  copyFileSync(devices, join(dist, 'devices.css'));
  copyFileSync(ledger, join(dist, 'ledger.css'));
  copyFileSync(htmx, join(dist, 'htmx.min.js'));
  copyFileSync(networkErrors, join(dist, 'network-errors.js'));
  console.log('05-htmx: built dist/static (styles.css, devices.css, ledger.css, htmx.min.js, network-errors.js)');
} else {
  const { prunePageCss, writePageCss } = await import('../shared/css-control/prune.mjs');
  const { renderDocument, renderLoginBody, renderSecureTransferCard } = await import('../shared/scenario-a/render.mjs');
  const { renderCommandFragment, renderDevicePanel, renderErrorFragment } = await import('./server/device-panel.mjs');
  const { seedDevices } = await import('../shared/server/devices.mjs');

  const html = (/** @type {string[]} */ ...parts) => ({ raw: parts.join('\n'), extension: 'html' });
  const doc = (/** @type {string} */ body) => renderDocument({ title: '', variant: '05-htmx', body });
  const card = (/** @type {any} */ notice) =>
    renderSecureTransferCard({ balanceText: '$0.00', hiddenFields: { _csrf: 'x', idempotencyKey: 'x' }, htmxButton: true, notice });
  const panel = { selected: 'd07', version: 1, devices: seedDevices() };
  const { dashboardStates, transactionsStates } = await import('../shared/ledger/css-content.mjs');
  const { DASHBOARD_POLL, FILTERS_FORM, pagerButton } = await import('./server/ledger-routes.mjs');
  const shared = [join(here, 'server', 'routes.mjs'), networkErrors];
  const htmxSafelist = ['htmx-request'];
  const pages = {
    login: { stylesheets: [styles], content: [html(doc(renderLoginBody({ csrfToken: 'x', error: 'x', username: 'x' }))), ...shared], safelist: [] },
    'secure-transfer': {
      stylesheets: [styles],
      content: [
        html(
          doc(`<main class="scenario-a">${card(null)}</main>`),
          card({ kind: 'error', message: 'x' }),
          card({ kind: 'success', amountText: '$1.00', recipient: 'x', balanceText: '$0.00', transactionId: 'x' }),
        ),
        ...shared,
      ],
      safelist: htmxSafelist,
    },
    'device-panel': {
      stylesheets: [styles, devices],
      content: [
        html(
          doc(renderDevicePanel({ panel: { ...panel, selected: null }, csrfToken: 'x', idempotencyKey: 'x' })),
          renderDevicePanel({ panel, csrfToken: 'x', idempotencyKey: 'x' }),
          renderCommandFragment({ panel, changed: ['d07'], kind: 'restart', actionId: 'x', idempotencyKey: 'x' }),
          renderCommandFragment({ panel, changed: ['d07'], kind: 'select', idempotencyKey: 'x' }),
          renderErrorFragment({ message: 'x', idempotencyKey: 'x' }),
        ),
        ...shared,
      ],
      safelist: htmxSafelist,
    },
    // Sprint 8: each ledger page against its own rendered HTML only (css-content.mjs), read with the
    // structured extractor; network-errors.js only acts inside the transfer card and the device
    // panel, so it adds nothing to these pages.
    dashboard: { stylesheets: [styles, ledger], content: [html(dashboardStates({ bodyAttributes: DASHBOARD_POLL }))], safelist: htmxSafelist, structured: true },
    transactions: { stylesheets: [styles, ledger], content: [html(transactionsStates({ formAttributes: FILTERS_FORM, pagerButton }))], safelist: htmxSafelist, structured: true },
  };
  const pruned = {};
  for (const [name, input] of Object.entries(pages)) pruned[name] = { ...(await prunePageCss(input)), safelist: input.safelist };
  const records = writePageCss({ example: here, dist: join(dist, '..'), pages: pruned });
  copyFileSync(htmx, join(dist, 'htmx.min.js'));
  copyFileSync(networkErrors, join(dist, 'network-errors.js'));
  (await import('../shared/css-control/csp.mjs')).writeDocumentHeaders(join(dist, '..'));
  const sizes = Object.entries(records).map(([name, r]) => `${name} ${r.bytes} B ${r.inline ? 'inline' : 'linked'}`);
  console.log(`05-htmx-css: built dist-css/static (htmx.min.js, network-errors.js) and dist-css.json (${sizes.join(', ')})`);
}
