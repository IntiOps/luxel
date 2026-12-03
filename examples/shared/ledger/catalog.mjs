// Scenarios B and C (SPEC.md): the closed lists and the visible texts every implementation shows,
// with no data and no imports, so the server (ledger.mjs, the HTMX routes, the vanilla build) and
// the browser bundles (the React views of 01 and 02) use the same values. The SQL behind each sort
// key stays in ledger.mjs (SORTS); ledger.mjs re-exports everything here.

/** Spending categories, in the chart's order; "Ingresos" holds income. */
export const SPEND_CATEGORIES = ['Alimentación', 'Transporte', 'Servicios', 'Vivienda', 'Salud', 'Ocio', 'Educación'];
export const CATEGORIES = [...SPEND_CATEGORIES, 'Ingresos'];

/** Sort keys (closed list, the same keys as ledger.mjs SORTS) → their labels, in the form's order. */
export const SORT_LABELS = {
  'date-desc': 'Más recientes',
  'date-asc': 'Más antiguos',
  'amount-desc': 'Mayor monto',
  'amount-asc': 'Menor monto',
  description: 'Descripción (A–Z)',
};
export const DEFAULT_SORT = 'date-desc';
export const MAX_QUERY_LENGTH = 40;

/** How often the dashboard asks the server whether anything changed (every implementation). */
export const DASHBOARD_POLL_MS = 5000;

/** Movement status → its label. */
export const STATUS_LABELS = { posted: 'Registrado', pending: 'Pendiente' };

/** "30/11/2026" from "2026-11-30" (the same text in every implementation). @param {string} iso */
export const formatLedgerDate = (iso) => `${iso.slice(8, 10)}/${iso.slice(5, 7)}/${iso.slice(0, 4)}`;

/** "10,000". @param {number} n */
export const formatCount = (n) => n.toLocaleString('en-US');

/** Scenario B's caption (its FVP marker). @param {number} count */
export const captionText = (count) => `${formatCount(count)} ${count === 1 ? 'movimiento' : 'movimientos'} en noviembre de 2026`;

/** Scenario C's summary (its FVP marker). @param {{ total: number, page: number, pages: number }} p */
export const summaryText = ({ total, page, pages }) =>
  `${formatCount(total)} ${total === 1 ? 'movimiento' : 'movimientos'} · página ${page} de ${pages}`;

/** Visible texts of both pages (SPEC.md), in one place. */
export const TEXT = {
  dashboardTitle: 'Panel',
  kpiIncome: 'Ingresos del mes',
  kpiSpend: 'Gastos del mes',
  kpiNet: 'Saldo neto',
  recent: 'Últimos movimientos',
  chart: 'Gastos por categoría',
  columns: ['Fecha', 'Descripción', 'Categoría', 'Monto', 'Estado'],
  transactionsTitle: 'Movimientos',
  search: 'Buscar',
  searchPlaceholder: 'Buscar descripción o comercio',
  category: 'Categoría',
  allCategories: 'Todas las categorías',
  sort: 'Orden',
  apply: 'Aplicar',
  previous: 'Anterior',
  next: 'Siguiente',
  loading: 'Cargando…',
};
