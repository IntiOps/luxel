// Sprint 7 control variant 05-htmx-css (ADR-023): the same routes as 05-htmx (same handlers,
// fragments, security controls and business code), with each page's pruned CSS from the control
// build (dist-css.json) in place of the shared stylesheets: inline when at most 4 096 B, with its
// hash added to the page's CSP style-src; otherwise one <link>.
//
// Sprint 8, Step 2 (early flush, the control variants' best equivalent of streaming): the pages
// that read data, /secure-transfer (Scenario A), /dashboard (B) and /transactions (C), write the
// status, the headers and the document's head (doctype, meta, title, inline CSS) with res.write
// BEFORE awaiting the data, then the rest (ledger-routes.mjs sendPage with `early`). The shared server
// flushes its compressor as soon as the response pauses, so the head leaves at once. Same headers
// and CSP as without it (no Content-Length, since the length is not known yet). The original
// 05-htmx (routes.mjs) keeps sending each page in one piece; its Scenario A code is not changed:
// this module has its own GET /secure-transfer, identical except for the early head.
import { join } from 'node:path';
import { readPageCss, stylesheetTag, withStyleHashes } from '../../shared/css-control/csp.mjs';
import { getTransferService } from '../../shared/server/business.mjs';
import { getSession } from '../../shared/server/session.mjs';
import { CSP, card, HEAD, handle as handleOriginal, ledgerRoutes, redirect, sendText } from './routes.mjs';

const { sendPage } = ledgerRoutes;

const pages = readPageCss(join(import.meta.dirname, '..', 'dist-css.json'));

/** @param {import('../../shared/css-control/csp.mjs').PageCss} page */
const style = (page) => ({ stylesheet: stylesheetTag(page), csp: withStyleHashes(CSP, page.inline ? [page.hash] : []) });

/** @type {import('./routes.mjs').PageStyles} */
const STYLES = {
  login: { ...style(pages.login), head: '' },
  'secure-transfer': { ...style(pages['secure-transfer']), head: HEAD },
  // devices.css is part of this page's pruned CSS (after styles.css, as the original links them).
  'device-panel': { ...style(pages['device-panel']), head: HEAD },
  // ledger.css is part of these pages' pruned CSS (after styles.css, as the original links them).
  dashboard: { ...style(pages.dashboard), head: HEAD },
  transactions: { ...style(pages.transactions), head: HEAD },
};

/** @param {import('node:http').IncomingMessage} req @param {import('node:http').ServerResponse} res */
export async function handle(req, res) {
  if ((req.url ?? '/').split('?')[0] === '/secure-transfer' && req.method === 'GET') {
    // routes.mjs's GET /secure-transfer, with the head written before the balance is read.
    const session = getSession(req.headers.cookie);
    if (!session?.user) {
      redirect(res, '/login');
      return true;
    }
    const service = await getTransferService();
    if (!service) {
      sendText(res, 503, 'Almacenamiento no configurado (DATABASE_URL).');
      return true;
    }
    const userId = session.user.id;
    await sendPage(res, { title: 'Transferencia Segura · Baseline 5 (HTMX)', style: STYLES['secure-transfer'], early: true }, async () => {
      const { balanceCents } = await service.getCheckingAccount(userId);
      return `<main class="scenario-a">${card(session, balanceCents)}</main>`;
    });
    return true;
  }
  return handleOriginal(req, res, STYLES, { early: true });
}
