// Baseline 4: vanilla JavaScript for Scenarios B (/dashboard) and C (/transactions)
// (examples/shared/ledger/SPEC.md), against the shared JSON API like the SPA. The static shells
// (build.mjs, examples/shared/ledger/render.mjs) hold no user data; this builds the same DOM
// with createElement / textContent only (never innerHTML). Every value comes from the server:
// this formats cents and dates and keeps the page shown.
//
//   B: GET /api/ledger/dashboard now and every 5 000 ms, fetch's default cache mode: the answer
//      carries ETag + `private, no-cache`, so the browser's HTTP cache revalidates it with
//      If-None-Match by itself (304 when nothing changed); the body is rebuilt only when the
//      version changed.
//   C: GET /api/ledger/transactions?q=&category=&sort=&page= for Aplicar (page 1) and for
//      Anterior / Siguiente (the page shown ± 1, with the form's CURRENT values).

const POLL_MS = 5000;
const STATUS = { posted: 'Registrado', pending: 'Pendiente' };
const COLUMNS = ['Fecha', 'Descripción', 'Categoría', 'Monto', 'Estado'];
const SVG = 'http://www.w3.org/2000/svg';

const grouped = new Intl.NumberFormat('en-US', { maximumFractionDigits: 0 });
function formatCents(cents) {
  const abs = Math.abs(cents);
  const text = `$${grouped.format(Math.trunc(abs / 100))}.${String(abs % 100).padStart(2, '0')}`;
  return cents < 0 ? `-${text}` : text;
}
const formatDate = (iso) => `${iso.slice(8, 10)}/${iso.slice(5, 7)}/${iso.slice(0, 4)}`;
const formatCount = (n) => n.toLocaleString('en-US');
const plural = (n, one, many) => `${formatCount(n)} ${n === 1 ? one : many}`;

function el(tag, attributes = {}, ...children) {
  const node = document.createElement(tag);
  for (const [name, value] of Object.entries(attributes)) node.setAttribute(name, value);
  for (const child of children) node.append(child);
  return node;
}
function svg(tag, attributes = {}, ...children) {
  const node = document.createElementNS(SVG, tag);
  for (const [name, value] of Object.entries(attributes)) node.setAttribute(name, value);
  for (const child of children) node.append(child);
  return node;
}

/** GET a ledger resource; null on a network error or an error status (the next try retries). */
async function getLedger(url) {
  let response;
  try {
    response = await fetch(url, { credentials: 'same-origin', headers: { Accept: 'application/json' } });
  } catch {
    return null;
  }
  if (response.status === 401) {
    location.assign('/login');
    return null;
  }
  return response.ok ? response.json() : null;
}

function movementsTable(rows, bodyTestId) {
  const head = el('tr', {}, ...COLUMNS.map((c) => el('th', c === 'Monto' ? { class: 'table__amount' } : {}, c)));
  const body = el('tbody', bodyTestId ? { 'data-testid': bodyTestId } : {});
  for (const m of rows) {
    body.append(
      el(
        'tr',
        {},
        el('td', { class: 'table__date' }, formatDate(m.bookedOn)),
        el('td', {}, m.description),
        el('td', { class: 'table__muted' }, m.category),
        el('td', { class: m.amountCents > 0 ? 'table__amount amount--in' : 'table__amount amount--out' }, formatCents(m.amountCents)),
        el('td', {}, el('span', { class: m.status === 'posted' ? 'badge badge--posted' : 'badge badge--pending' }, STATUS[m.status])),
      ),
    );
  }
  return el('div', { class: 'ledger-table-wrap' }, el('table', { class: 'table ledger-table' }, el('thead', {}, head), body));
}

/* ------------------------------------------------------- Scenario B */

function kpi(testid, label, cents) {
  return el('div', { class: 'card ledger-kpi', 'data-testid': testid }, el('span', { class: 'ledger-kpi__label' }, label), el('span', { class: 'ledger-kpi__value' }, formatCents(cents)));
}

function dashboardBody(d) {
  const bars = el('ul', { class: 'ledger-bars' });
  for (const s of d.chart.sections) {
    // The chart's scale is the server's: viewBox 0..maxCents, rect height = the section's cents.
    bars.append(
      el(
        'li',
        { class: 'ledger-bar', 'data-testid': 'bar' },
        el('span', { class: 'ledger-bar__value' }, formatCents(s.cents)),
        svg('svg', { class: 'ledger-bar__plot', viewBox: `0 0 1 ${d.chart.maxCents}`, preserveAspectRatio: 'none', 'aria-hidden': 'true' }, svg('rect', { class: 'ledger-bar__fill', width: '1', height: String(s.cents) })),
        el('span', { class: 'ledger-bar__label' }, s.category),
      ),
    );
  }
  return [
    el('p', { class: 'ledger__caption', 'data-testid': 'caption' }, `${plural(d.kpis.count, 'movimiento', 'movimientos')} en noviembre de 2026`),
    el('div', { class: 'ledger-kpis' }, kpi('kpi-income', 'Ingresos del mes', d.kpis.incomeCents), kpi('kpi-spend', 'Gastos del mes', d.kpis.spendCents), kpi('kpi-net', 'Saldo neto', d.kpis.netCents)),
    el(
      'div',
      { class: 'ledger__grid' },
      el('section', { class: 'card panel ledger-panel', 'data-testid': 'recent' }, el('h2', { class: 'ledger__heading' }, 'Últimos movimientos'), movementsTable(d.recent.rows)),
      el('section', { class: 'card panel ledger-panel', 'data-testid': 'chart' }, el('h2', { class: 'ledger__heading' }, 'Gastos por categoría'), bars),
    ),
  ];
}

function initDashboard(container) {
  let shown = null;
  const poll = async () => {
    const d = await getLedger('/api/ledger/dashboard');
    if (!d || (shown && shown.version === d.version)) return;
    shown = d;
    container.replaceChildren(...dashboardBody(d));
  };
  poll();
  setInterval(poll, POLL_MS);
}

/* ------------------------------------------------------- Scenario C */

function initTransactions(form, results) {
  let ticket = 0;
  const current = () => {
    const data = new FormData(form);
    return { q: String(data.get('q') ?? ''), category: String(data.get('category') ?? ''), sort: String(data.get('sort') ?? '') };
  };
  const pagerButton = (which, label, disabled, page) => {
    const button = el('button', { class: 'button button--ghost', type: 'button', 'data-pager': which }, label);
    button.disabled = disabled;
    button.addEventListener('click', () => load(page));
    return button;
  };
  const show = (p) =>
    results.replaceChildren(
      el('p', { class: 'ledger__summary', 'data-testid': 'summary' }, `${plural(p.total, 'movimiento', 'movimientos')} · página ${p.page} de ${p.pages}`),
      movementsTable(p.rows, 'rows'),
      el('nav', { class: 'ledger-pager' }, pagerButton('previous', 'Anterior', p.page <= 1, p.page - 1), pagerButton('next', 'Siguiente', p.page >= p.pages, p.page + 1)),
    );
  async function load(page) {
    const mine = ++ticket;
    const params = new URLSearchParams({ ...current(), page: String(page) });
    const p = await getLedger(`/api/ledger/transactions?${params}`);
    if (p && mine === ticket) show(p);
  }
  form.addEventListener('submit', (event) => {
    event.preventDefault();
    load(1);
  });
  load(1);
}

const dashboard = document.getElementById('ledger-dashboard');
const filters = document.getElementById('ledger-filters');
const results = document.getElementById('ledger-results');
if (dashboard) initDashboard(dashboard);
if (filters && results) initTransactions(filters, results);
