// Sprint 7 control variant 04-vanilla-css (ADR-023): the same routes as 04-vanilla, plus the CSP
// of each page with an inline style. The shared server has already set its static CSP
// (style-src 'self'); for /login and /secure-transfer this adds the page's style hash to style-src
// and leaves the rest of the policy as it is. The pages themselves are still served by the shared
// server as static files (dist-css/), exactly like 04-vanilla's.
import { join } from 'node:path';
import { readPageCss, withStyleHashes } from '../shared/css-control/csp.mjs';
import { handle as handleOriginal } from './routes.mjs';

const pages = readPageCss(join(import.meta.dirname, 'dist-css.json'));

/** @param {import('node:http').IncomingMessage} req @param {import('node:http').ServerResponse} res */
export async function handle(req, res) {
  const path = (req.url ?? '/').split('?')[0].replace(/\/+$/, '').slice(1);
  const page = Object.hasOwn(pages, path) ? pages[path] : null;
  if (page?.inline && (req.method === 'GET' || req.method === 'HEAD')) {
    res.setHeader('Content-Security-Policy', withStyleHashes(String(res.getHeader('Content-Security-Policy')), [page.hash]));
  }
  return handleOriginal(req, res);
}
