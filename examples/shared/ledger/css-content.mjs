// Sprint 8 fairness control (ADR-023 discipline, applied to Scenarios B and C): what /dashboard and
// /transactions can render, page by page, for the CSS control builds (02-react-astro-css,
// 04-vanilla-css, 05-htmx-css). Each page is pruned against ITS OWN rendered HTML in every state
// it can show, never against source files that also name the other page's classes (ledger.js,
// ledger-routes.mjs, the React views and their helpers), which kept rules no element of the page
// can match. Build-time only; no implementation loads this at run time.
//
// States (sample data, values do not matter, every class and element does):
//   /dashboard     the loading placeholder (01/04 before the first answer) and the dashboard with
//                  income and spending rows, posted and pending, and all seven bars; the polled
//                  fragment (05) is the same body;
//   /transactions  the loading placeholder, and the results of a first, a middle, a last and a
//                  single page (pager buttons enabled and disabled) and of an empty search.
// The DOM is the one render.mjs writes. 04's ledger.js and 02's React views build the same
// elements and classes (by design, see their headers); assertClassesCovered checks, at build time,
// that every class those sources can set is in these states, so a class added to one of them
// without a state here fails the control build instead of losing its rules.
import { readFileSync } from 'node:fs';
import { renderDocument } from '../scenario-a/render.mjs';
import { SPEND_CATEGORIES } from './catalog.mjs';
import { LOADING, renderDashboardBody, renderDashboardMain, renderResults, renderTransactionsMain } from './render.mjs';

/** @param {number} amountCents @param {'posted' | 'pending'} status */
const movement = (amountCents, status) => ({ id: 'mv-1', bookedOn: '2026-11-30', description: 'x', counterparty: 'x', category: 'Ocio', amountCents, status });
const rows = [movement(100, 'posted'), movement(-100, 'pending')];
const dashboard = {
  version: 1,
  kpis: { version: 1, incomeCents: 100, spendCents: 100, netCents: 0, count: 2 },
  recent: { version: 1, rows },
  chart: { version: 1, maxCents: 100, sections: SPEND_CATEGORIES.map((category) => ({ category, cents: 100 })) },
};
/** @param {number} page @param {number} pages @param {any[]} [list] */
const page = (page, pages, list = rows) => ({ version: 1, total: list.length, page, pages, rows: list });
const doc = (/** @type {string} */ body) => renderDocument({ title: 'x', variant: 'x', body });

/**
 * Every state of /dashboard, as HTML.
 * @param {{ bodyAttributes?: string }} [options] the poll attributes 05 puts on the body
 * @returns {string}
 */
export function dashboardStates({ bodyAttributes = '' } = {}) {
  return [doc(renderDashboardMain({ body: LOADING, bodyAttributes })), doc(renderDashboardMain({ body: renderDashboardBody(dashboard), bodyAttributes })), renderDashboardBody(dashboard)].join('\n');
}

/**
 * Every state of /transactions, as HTML.
 * @param {{ formAttributes?: string, pagerButton?: (page: number) => string }} [options] 05's hx-* attributes
 * @returns {string}
 */
export function transactionsStates({ formAttributes = '', pagerButton } = {}) {
  const results = (/** @type {any} */ p) => renderResults(p, pagerButton ? { pagerButton } : {});
  const filters = { q: 'x', category: 'Ingresos', sort: 'date-desc' };
  return [
    doc(renderTransactionsMain({ filters, results: LOADING, formAttributes })),
    doc(renderTransactionsMain({ filters, results: results(page(1, 3)), formAttributes })),
    results(page(2, 3)),
    results(page(3, 3)),
    results(page(1, 1)),
    results(page(1, 1, [])),
  ].join('\n');
}

/** The classes in some HTML. @param {string} html */
const htmlClasses = (html) => new Set([...html.matchAll(/\sclass="([^"]*)"/g)].flatMap((m) => m[1].split(/\s+/).filter(Boolean)));

/**
 * Every class a source file can set: the string literals in its class / className expressions
 * (`class: 'a b'`, `className="a"`, `className={x ? 'a' : 'b'}`).
 * @param {string} file
 */
export function sourceClasses(file) {
  const text = readFileSync(file, 'utf8');
  const found = new Set();
  for (const m of text.matchAll(/\b(?:className|class)\s*(?:=|:)\s*(\{[^}\n]*\}|'[^']*'|"[^"]*"|[^,}\n]+)/g)) {
    // A literal compared in a condition (`status === 'posted' ? …`) is a value, not a class.
    const expression = m[1].replace(/[!=]==?\s*(?:'[^']*'|"[^"]*")/g, '');
    for (const literal of expression.matchAll(/'([^']*)'|"([^"]*)"/g)) for (const c of (literal[1] ?? literal[2]).split(/\s+/)) if (/^[a-z][a-z0-9_-]*$/.test(c)) found.add(c);
  }
  return found;
}

/**
 * Fails the control build when a source can set a class that none of the states shows.
 * @param {{ sources: string[], html: string, label: string }} options
 */
export function assertClassesCovered({ sources, html, label }) {
  const shown = htmlClasses(html);
  const missing = sources.flatMap((file) => [...sourceClasses(file)].filter((c) => !shown.has(c)).map((c) => `${c} (${file})`));
  if (missing.length) throw new Error(`css-control ${label}: classes set at run time but in no state of shared/ledger/css-content.mjs: ${missing.join(', ')}`);
}
