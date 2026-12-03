// Scenarios B (/dashboard) and C (/transactions) as HTML strings (SPEC.md), for the baselines
// without React: 05-htmx renders them per request (pages and fragments), 04-vanilla renders the
// static shells at build time (its script then builds the same elements with createElement), and
// the CSS control builds prune against them. The DOM matches what the React views render
// (LedgerDashboardView.tsx, LedgerTransactionsView.tsx): same elements, attributes and classes.
// Every dynamic value goes through escapeHtml.
//
// Bars: their height comes from data, and every CSP here forbids inline styles, so each bar is an
// SVG whose viewBox is the chart's scale (0..maxCents, sent by the server) and whose rect height is
// the section's cents; preserveAspectRatio="none" stretches it to the plot box and ledger.css flips
// it so it grows from the bottom. Nothing is computed to draw it.
import { escapeHtml, formatCents } from '../scenario-a/render.mjs';
import { captionText, CATEGORIES, formatLedgerDate, SORT_LABELS, STATUS_LABELS, summaryText, TEXT } from './catalog.mjs';

/**
 * @typedef {import('../server/ledger.mjs').Movement} Movement
 * @typedef {import('../server/ledger.mjs').Dashboard} Dashboard
 * @typedef {import('../server/ledger.mjs').TransactionsPage} TransactionsPage
 * @typedef {{ q: string, category: string, sort: string }} Filters
 */

export const DASHBOARD_TESTID = 'ledger-dashboard';
export const TRANSACTIONS_TESTID = 'ledger-transactions';

const head = () => `<thead><tr>${TEXT.columns.map((c) => `<th${c === 'Monto' ? ' class="table__amount"' : ''}>${escapeHtml(c)}</th>`).join('')}</tr></thead>`;

/** One movement as a table row. @param {Movement} m */
export const renderMovementRow = (m) =>
  `<tr><td class="table__date">${escapeHtml(formatLedgerDate(m.bookedOn))}</td><td>${escapeHtml(m.description)}</td>` +
  `<td class="table__muted">${escapeHtml(m.category)}</td>` +
  `<td class="table__amount ${m.amountCents > 0 ? 'amount--in' : 'amount--out'}">${escapeHtml(formatCents(m.amountCents))}</td>` +
  `<td><span class="badge ${m.status === 'posted' ? 'badge--posted' : 'badge--pending'}">${escapeHtml(STATUS_LABELS[m.status])}</span></td></tr>`;

/** @param {Movement[]} rows @param {string} [tbodyAttributes] */
const table = (rows, tbodyAttributes = '') =>
  `<div class="ledger-table-wrap"><table class="table ledger-table">${head()}<tbody${tbodyAttributes}>${rows.map(renderMovementRow).join('')}</tbody></table></div>`;

/** @param {string} testid @param {string} label @param {number} cents */
const kpi = (testid, label, cents) =>
  `<div class="card ledger-kpi" data-testid="${testid}"><span class="ledger-kpi__label">${escapeHtml(label)}</span><span class="ledger-kpi__value">${escapeHtml(formatCents(cents))}</span></div>`;

/** @param {{ category: string, cents: number }} s @param {number} maxCents */
const bar = (s, maxCents) =>
  `<li class="ledger-bar" data-testid="bar"><span class="ledger-bar__value">${escapeHtml(formatCents(s.cents))}</span>` +
  `<svg class="ledger-bar__plot" viewBox="0 0 1 ${Number(maxCents)}" preserveAspectRatio="none" aria-hidden="true"><rect class="ledger-bar__fill" width="1" height="${Number(s.cents)}"></rect></svg>` +
  `<span class="ledger-bar__label">${escapeHtml(s.category)}</span></li>`;

/** What changes on the dashboard (the inside of .ledger__body): the unit HTMX swaps. @param {Dashboard} d */
export function renderDashboardBody(d) {
  return (
    `<p class="ledger__caption" data-testid="caption">${escapeHtml(captionText(d.kpis.count))}</p>` +
    `<div class="ledger-kpis">${kpi('kpi-income', TEXT.kpiIncome, d.kpis.incomeCents)}${kpi('kpi-spend', TEXT.kpiSpend, d.kpis.spendCents)}${kpi('kpi-net', TEXT.kpiNet, d.kpis.netCents)}</div>` +
    '<div class="ledger__grid">' +
    `<section class="card panel ledger-panel" data-testid="recent"><h2 class="ledger__heading">${escapeHtml(TEXT.recent)}</h2>${table(d.recent.rows)}</section>` +
    `<section class="card panel ledger-panel" data-testid="chart"><h2 class="ledger__heading">${escapeHtml(TEXT.chart)}</h2>` +
    `<ul class="ledger-bars">${d.chart.sections.map((s) => bar(s, d.chart.maxCents)).join('')}</ul></section>` +
    '</div>'
  );
}

export const LOADING = `<p class="panel__meta">${escapeHtml(TEXT.loading)}</p>`;

/**
 * The dashboard page's <main>. `body` is renderDashboardBody(...) or, for a static shell, LOADING.
 * @param {{ body: string, bodyAttributes?: string }} options bodyAttributes: constant strings only
 */
export const renderDashboardMain = ({ body, bodyAttributes = '' }) =>
  `<main class="ledger" data-testid="${DASHBOARD_TESTID}"><h1>${escapeHtml(TEXT.dashboardTitle)}</h1>` +
  `<div class="ledger__body" id="ledger-dashboard"${bodyAttributes ? ` ${bodyAttributes}` : ''}>${body}</div></main>`;

/** @param {string} value @param {string} label @param {string} current */
const option = (value, label, current) => `<option value="${escapeHtml(value)}"${value === current ? ' selected' : ''}>${escapeHtml(label)}</option>`;

/**
 * The filters form. Without JavaScript it is a plain GET form to /transactions.
 * @param {Filters} filters @param {string} [formAttributes] constant strings only
 */
export function renderFilters(filters, formAttributes = '') {
  return (
    `<form class="ledger-filters" id="ledger-filters" method="get" action="/transactions"${formAttributes ? ` ${formAttributes}` : ''}>` +
    `<div class="filters__field"><label for="ledger-q">${escapeHtml(TEXT.search)}</label>` +
    `<input id="ledger-q" name="q" type="text" maxlength="40" autocomplete="off" placeholder="${escapeHtml(TEXT.searchPlaceholder)}" value="${escapeHtml(filters.q)}"></div>` +
    `<div class="filters__field"><label for="ledger-category">${escapeHtml(TEXT.category)}</label><select id="ledger-category" name="category">` +
    `${option('', TEXT.allCategories, filters.category)}${CATEGORIES.map((c) => option(c, c, filters.category)).join('')}</select></div>` +
    `<div class="filters__field"><label for="ledger-sort">${escapeHtml(TEXT.sort)}</label><select id="ledger-sort" name="sort">` +
    `${Object.entries(SORT_LABELS).map(([key, label]) => option(key, label, filters.sort)).join('')}</select></div>` +
    `<button class="button" type="submit">${escapeHtml(TEXT.apply)}</button></form>`
  );
}

/**
 * One page of results: the summary, the table and the pager (the unit HTMX swaps). `pagerButton`
 * adds the attributes of a pager button that goes to `page` (05-htmx: hx-get with the form's
 * current values); without it the buttons are plain (04-vanilla's script handles them).
 * @param {TransactionsPage} p @param {{ pagerButton?: (page: number) => string }} [options]
 */
export function renderResults(p, { pagerButton } = {}) {
  /** @param {'previous' | 'next'} which @param {string} label @param {number} page @param {boolean} disabled */
  const button = (which, label, page, disabled) =>
    `<button class="button button--ghost" type="button" data-pager="${which}"${disabled ? ' disabled' : ''}${pagerButton && !disabled ? ` ${pagerButton(page)}` : ''}>${escapeHtml(label)}</button>`;
  return (
    `<p class="ledger__summary" data-testid="summary">${escapeHtml(summaryText(p))}</p>` +
    table(p.rows, ' data-testid="rows"') +
    `<nav class="ledger-pager">${button('previous', TEXT.previous, p.page - 1, p.page <= 1)}${button('next', TEXT.next, p.page + 1, p.page >= p.pages)}</nav>`
  );
}

/**
 * The transactions page's <main>. `results` is renderResults(...) or, for a static shell, LOADING.
 * @param {{ filters: Filters, results: string, formAttributes?: string }} options
 */
export const renderTransactionsMain = ({ filters, results, formAttributes = '' }) =>
  `<main class="ledger" data-testid="${TRANSACTIONS_TESTID}"><h1>${escapeHtml(TEXT.transactionsTitle)}</h1>` +
  `<section class="card panel ledger-panel">${renderFilters(filters, formAttributes)}` +
  `<div class="ledger-results" id="ledger-results">${results}</div></section></main>`;
