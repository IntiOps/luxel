// Baseline 5 (HTMX), Scenarios B and C (examples/shared/ledger/SPEC.md), mounted by routes.mjs:
//
//   GET /dashboard          → Scenario B, 302 to /login without a session. Its body polls
//                             GET /htmx/dashboard every 5 s (hx-trigger="every 5s") and swaps it.
//   GET /htmx/dashboard     → the dashboard's body as a fragment: ETag + private, no-cache; 304
//                             with no body when If-None-Match is the current ETag.
//   GET /transactions       → Scenario C; ?q=&category=&sort=&page= (the form works without JS).
//   GET /htmx/transactions  → summary + table + pager as a fragment, for the hx-get form (Aplicar,
//                             page 1) and the pager (the page shown ± 1 with the form's CURRENT
//                             values: hx-include of the form).
// Data only through ledgerOps (one statement per read). The fragments change nothing (GET), so they
// need a session and nothing else; they carry the API header policy (ADR-006).
//
// Kept apart from routes.mjs on purpose: the CSS control build prunes the Scenario A pages
// against routes.mjs's source, so ledger words there would change those pages' CSS.
import { useApiHeaders } from '../../shared/server/api-headers.mjs';
import { getLedgerPool, ledgerOps, normalizeQuery } from '../../shared/server/ledger.mjs';
import { getSession } from '../../shared/server/session.mjs';
import { escapeHtml, renderDocument, renderDocumentHead, renderDocumentRest } from '../../shared/scenario-a/render.mjs';
import { renderDashboardBody, renderDashboardMain, renderResults, renderTransactionsMain } from '../../shared/ledger/render.mjs';

/** @typedef {import('node:http').IncomingMessage} Req */
/** @typedef {import('node:http').ServerResponse} Res */
/** @typedef {{ stylesheet?: string, head: string, csp: string }} PageStyle */
/** @typedef {{ dashboard: PageStyle, transactions: PageStyle }} LedgerStyles */

const NO_STORE = 'private, no-store';
const DASHBOARD_CACHE = 'private, no-cache';
const STORAGE_MISSING = 'Almacenamiento no configurado (DATABASE_URL).';

// The dashboard's body polls its fragment every 5 s and swaps it in place. htmx's XHR goes through
// the browser's HTTP cache, which revalidates the fragment with If-None-Match by itself.
export const DASHBOARD_POLL = 'hx-get="/htmx/dashboard" hx-trigger="every 5s" hx-swap="innerHTML"';
// Aplicar sends the form (no page: page 1).
export const FILTERS_FORM = 'hx-get="/htmx/transactions" hx-target="#ledger-results" hx-swap="innerHTML"';
/** Anterior / Siguiente: the form's current values (hx-include) and the page next to the one shown. @param {number} page */
export const pagerButton = (page) =>
  `hx-get="/htmx/transactions" hx-include="#ledger-filters" hx-vals="${escapeHtml(JSON.stringify({ page }))}" hx-target="#ledger-results" hx-swap="innerHTML"`;

/** Scenario C's query from a request URL (closed lists and bounds: normalizeQuery). @param {Req} req */
function transactionsQuery(req) {
  const params = new URL(req.url ?? '/', 'http://localhost').searchParams;
  return normalizeQuery({ q: params.get('q') ?? '', category: params.get('category') ?? '', sort: params.get('sort') ?? '', page: params.get('page') ?? '' });
}

/**
 * @param {{
 *   sendHtml: (res: Res, status: number, html: string, headers?: Record<string, string>, csp?: string) => void,
 *   sendText: (res: Res, status: number, message: string) => void,
 *   redirect: (res: Res, location: string) => void,
 *   head: string, csp: string, scripts: string, variant: string,
 * }} helpers routes.mjs's response helpers and page constants, so both modules answer alike
 */
export function createLedgerRoutes({ sendHtml, sendText, redirect, head, csp, scripts, variant }) {
  /** The original pages link the shared stylesheet and ledger.css; 05-htmx-css passes its own. @type {LedgerStyles} */
  const linkedStyles = {
    dashboard: { head: `<link rel="stylesheet" href="/static/ledger.css">${head}`, csp },
    transactions: { head: `<link rel="stylesheet" href="/static/ledger.css">${head}`, csp },
  };

  /**
   * Sends a page whose body needs a data read (`readBody`). The original 05-htmx reads first and
   * sends the whole document at once (sendHtml). With `early` (the control variant 05-htmx-css,
   * Sprint 8 early flush) the status, the headers and the document's head (doctype, meta, title,
   * CSS) are written BEFORE the read, so they leave while the server waits for PostgreSQL (the
   * shared server flushes its compressor when a response pauses); the rest follows with the data.
   * The same headers either way, minus Content-Length when streamed. A read that fails after the
   * head went out ends the response with the shared server's error text (the status is sent).
   * @param {Res} res @param {{ title: string, style: PageStyle, early?: boolean }} page @param {() => Promise<string>} readBody
   */
  async function sendPage(res, { title, style, early = false }, readBody) {
    const doc = { title, variant, head: style.head, stylesheet: style.stylesheet, scripts };
    if (!early) {
      const body = await readBody();
      sendHtml(res, 200, renderDocument({ ...doc, body }), {}, style.csp);
      return;
    }
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': NO_STORE, 'Content-Security-Policy': style.csp, Vary: 'Cookie' });
    res.write(renderDocumentHead(doc));
    const body = await readBody();
    res.end(renderDocumentRest({ body, scripts }));
  }

  /** A fragment: an API response (ADR-006), never rendered as a document. @param {Res} res @param {string} html @param {Record<string, string>} [headers] */
  function sendFragment(res, html, headers = {}) {
    useApiHeaders(res);
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Content-Length': Buffer.byteLength(html), ...headers });
    res.end(html);
  }

  /**
   * GET /htmx/dashboard. The documented exception to the fragments' `no-store` (as GET
   * /api/ledger/dashboard): `ETag: "<version>"` and `Cache-Control: private, no-cache` let the
   * browser's HTTP cache keep the last answer and revalidate it with If-None-Match on every poll,
   * so an unchanged dashboard is a 304 with no body. nosniff and CORP stay; Vary: Cookie because
   * the answer depends on the session.
   * @param {Req} req @param {Res} res @param {string} userId
   */
  async function dashboardFragment(req, res, userId) {
    const pool = await getLedgerPool();
    if (!pool) return sendText(res, 503, STORAGE_MISSING);
    const dashboard = await ledgerOps.dashboard(pool, userId);
    const etag = `"${dashboard.version}"`;
    const cache = { ETag: etag, 'Cache-Control': DASHBOARD_CACHE, Vary: 'Cookie' };
    if (req.headers['if-none-match'] === etag) {
      useApiHeaders(res);
      res.writeHead(304, cache);
      res.end();
      return;
    }
    sendFragment(res, renderDashboardBody(dashboard), cache);
  }

  /**
   * @param {Req} req @param {Res} res @param {LedgerStyles} styles @param {{ early?: boolean }} [options]
   * @returns {Promise<boolean>} true when the request was one of these routes
   */
  async function handle(req, res, styles, { early = false } = {}) {
    const path = (req.url ?? '/').split('?')[0];
    const method = req.method ?? 'GET';
    const page = path === '/dashboard' || path === '/transactions';
    const fragment = path === '/htmx/dashboard' || path === '/htmx/transactions';
    if (!(page && method === 'GET') && !fragment) return false;

    if (fragment && method !== 'GET') {
      req.resume();
      res.setHeader('Allow', 'GET');
      sendText(res, 405, 'Method Not Allowed');
      return true;
    }
    const session = getSession(req.headers.cookie);
    if (!session?.user) {
      if (page) redirect(res, '/login');
      else sendText(res, 401, 'Sesión no válida.');
      return true;
    }
    const userId = session.user.id;
    if (path === '/htmx/dashboard') {
      await dashboardFragment(req, res, userId);
      return true;
    }
    const pool = await getLedgerPool();
    if (!pool) {
      sendText(res, 503, STORAGE_MISSING);
      return true;
    }
    if (path === '/dashboard') {
      await sendPage(res, { title: 'Panel · Baseline 5 (HTMX)', style: styles.dashboard, early }, async () =>
        renderDashboardMain({ body: renderDashboardBody(await ledgerOps.dashboard(pool, userId)), bodyAttributes: DASHBOARD_POLL }),
      );
      return true;
    }
    const query = transactionsQuery(req);
    if (path === '/htmx/transactions') {
      sendFragment(res, renderResults(await ledgerOps.transactions(pool, userId, query), { pagerButton }));
      return true;
    }
    await sendPage(res, { title: 'Movimientos · Baseline 5 (HTMX)', style: styles.transactions, early }, async () =>
      renderTransactionsMain({
        filters: { q: query.q, category: query.category, sort: query.sort },
        results: renderResults(await ledgerOps.transactions(pool, userId, query), { pagerButton }),
        formAttributes: FILTERS_FORM,
      }),
    );
    return true;
  }

  return { linkedStyles, sendPage, handle };
}
