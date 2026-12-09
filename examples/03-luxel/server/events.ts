// The server side of the lab's Luxel views, written with defineEvent and defineLoad (ADR-018;
// Sprint 7 ADR-024/025). Handlers work with state paths and message keys only; the framework
// translates them to zone changes and the gateway to slot indices. Authorization (the contract's
// policies and the scope of every id), idempotency, the transaction and the version check are the
// framework's. The business rules and every aggregate are the shared backend's (PostgreSQL).
//
// Versions (Sprint 7): a load reads its state and the version of the resources it shows in ONE
// statement (ctx.snapshot); an event that changes a resource locks it and returns its version
// (`lock`), and its business UPDATE moves that version itself, as the baselines' does.
import { defineSubject } from '@luxel-framework/server';
import { formatCents } from '../../shared/scenario-a/render.mjs';
import { parseAmountToCents, validateTransfer } from '../../shared/server/business.mjs';
import { REFERENCE_DATE_MS } from '../../shared/server/data.mjs';
import { panelOps } from '../../shared/server/devices.mjs';
import { zoneOf } from '../../shared/server/roles.mjs';
import { agencyOps, collectionOps, guideOps, productOps } from '../../shared/server/pilot.mjs';
import { accountOps } from '../../shared/server/store/postgres.mjs';
import { CATEGORIES, DEFAULT_SORT, formatLedgerDate, ledgerOps, SORT_LABELS } from '../../shared/server/ledger.mjs';
import { deviceMessage, selectedMessage, summaryMessage } from '../../shared/device-panel/text.mjs';
import { defineEvent, defineLoad, events, views } from '../.luxel/server.js';
import { type Db, labLatency, shared } from './lab.js';

const userOf = (ctx: { session: { userId: string | null } }) => ctx.session.userId as string;

/* ── Scenario A ───────────────────────────────────────────────────── */

// One statement (the baselines' read): the balance and the account's version.
export const transferLoad = defineLoad(views.secureTransfer, async (ctx) => {
  const account = await accountOps.read(ctx.tx as Db, userOf(ctx));
  return ctx.snapshot(account.version, { 'account.balance': account.balanceCents });
});

export const transferSubmit = defineEvent(
  events.transferSubmit,
  async ({ recipient, amount }, ctx) => {
    const amountCents = parseAmountToCents(amount);
    if (amountCents === null) return ctx.reject('VALIDATION', 'Ingresa un monto válido con hasta dos decimales.');
    const valid = validateTransfer({ recipient, amountCents });
    if (!valid.ok) return ctx.reject('VALIDATION', valid.message);
    await labLatency('TRANSFER_LATENCY_MS', 400);
    // The baselines' debit, version included (one UPDATE moves the balance and the version).
    const debit = await accountOps.debit(ctx.tx as Db, { userId: userOf(ctx), amountCents, recipient: valid.recipient, idempotencyKey: ctx.eventId, bumpVersion: true });
    if (debit.status === 'insufficient_funds') return ctx.reject('INSUFFICIENT_FUNDS', `El monto supera tu saldo disponible (${formatCents(debit.balanceCents)}).`);
    return ctx
      .set('account.balance', debit.balanceCents)
      .success('paymentAuthorized', formatCents(amountCents), valid.recipient, formatCents(debit.balanceCents), debit.transactionId)
      .version(debit.version);
  },
  { lock: (ctx) => accountOps.lock(ctx.tx as Db, userOf(ctx)) },
);

/* ── D-mini ───────────────────────────────────────────────────────── */

const restartItem = (selected: string | null) => selected === null ? [] : [{ id: selected, label: 'Reiniciar dispositivo' }];

export const panelSubject = defineSubject(views.devicePanel, 'device', async ({ tx, session }) =>
  (await panelOps.read(tx as Db, userOf({ session }), true)).selected,
);

export const panelLoad = defineLoad(views.devicePanel, async (ctx) => {
  const panel = await panelOps.snapshot(ctx.tx as Db, userOf(ctx));
  return ctx.snapshot(panel.version, {
    'panel.summary': shared(ctx, summaryMessage(panel)),
    'panel.selected': shared(ctx, selectedMessage(panel)),
    'panel.restart': restartItem(panel.selected),
    'panel.devices': panel.devices.map((d) => ({ id: d.deviceId, label: shared(ctx, deviceMessage(d, d.deviceId === panel.selected)) })),
  });
});

const panelLock = { lock: (ctx: { tx: unknown; session: { userId: string | null } }) => panelOps.lock(ctx.tx as Db, userOf(ctx)) };

export const deviceSelect = defineEvent(
  events.deviceSelect,
  async (_input, ctx) => {
    const userId = userOf(ctx);
    const selected = await panelOps.select(ctx.tx as Db, userId, await panelOps.read(ctx.tx as Db, userId, true), ctx.param, { bumpVersion: true });
    if (!selected.ok) return ctx.reject('VALIDATION', 'Dispositivo desconocido.');
    const { panel } = selected;
    let changes = ctx.set('panel.selected', shared(ctx, selectedMessage(panel))).set('panel.restart', restartItem(panel.selected)).version(panel.version);
    for (const id of selected.changed) {
      const device = panel.devices.find((d) => d.deviceId === id);
      if (device) changes = changes.item('panel.devices', id, { label: shared(ctx, deviceMessage(device, id === panel.selected)) });
    }
    return changes;
  },
  panelLock,
);

export const deviceRestart = defineEvent(
  events.deviceRestart,
  async (_input, ctx) => {
    const userId = userOf(ctx);
    const panelAtTarget = { ...await panelOps.read(ctx.tx as Db, userId, true), selected: ctx.target };
    const restarted = await panelOps.restart(ctx.tx as Db, userId, panelAtTarget, { bumpVersion: true });
    if (!restarted.ok) return ctx.reject('VALIDATION', restarted.message);
    const { panel, device } = restarted;
    const now = panel.devices.find((d) => d.deviceId === device.deviceId) ?? device;
    return ctx
      .item('panel.devices', device.deviceId, { label: shared(ctx, deviceMessage(now, true)) })
      .set('panel.selected', shared(ctx, selectedMessage(panel)))
      .set('panel.summary', shared(ctx, summaryMessage(panel)))
      .success('restarted', device.name, restarted.actionId)
      .version(panel.version);
  },
  panelLock,
);

/* ── Guía de remisión (Sprint 7) ──────────────────────────────────── */

const MAX_LINES = 50;
const emptyLine = (id: string) => ({ id, product: '', qty: '1', amount: 0 });
type Line = { readonly key: string; readonly product: string; readonly qty: string };

/** Lines → their amounts and the total, from PostgreSQL; the changes that show them. */
async function priced(ctx: { tx: unknown }, lines: readonly Line[]) {
  return guideOps.price(ctx.tx as Db, lines);
}

export const guideLoad = defineLoad(views.guide, async (ctx) => {
  const zone = zoneOf(ctx.session.userId) ?? '';
  const [products, agencies] = await Promise.all([productOps.list(ctx.tx as Db), agencyOps.search(ctx.tx as Db, zone, '', 20)]);
  // A new guide shows no versioned resource: version 0.
  return ctx.snapshot(
    0,
    {
      'guide.agencies': agencies.map((a) => ({ key: a.id, label: `${a.code} · ${a.name}` })),
      'guide.lines': [emptyLine('l1')],
      'guide.total': 0,
      'guide.count': ctx.plural('lines', 1, '1'),
    },
    { 'guide.products': products.map((p) => ({ key: p.id, label: `${p.name} (${formatCents(p.priceCents)})` })) },
  );
});

export const guideAgencySearch = defineEvent(events.guideAgencySearch, async ({ agencyq }, ctx) => {
  const zone = zoneOf(ctx.session.userId) ?? '';
  const found = await agencyOps.search(ctx.tx as Db, zone, agencyq.trim().slice(0, 40), 20);
  return ctx.set(
    'guide.agencies',
    found.map((a) => ({ key: a.id, label: `${a.code} · ${a.name}` })),
  );
});

export const guideLineAdd = defineEvent(events.guideLineAdd, async ({ lines }, ctx) => {
  if (lines.length >= MAX_LINES) return ctx.reject('VALIDATION', ctx.message('full', String(MAX_LINES)));
  const used = new Set(lines.map((l) => l.key));
  const key = Array.from({ length: MAX_LINES }, (_, i) => `l${i + 1}`).find((k) => !used.has(k)) as string;
  const { total } = await priced(ctx, lines);
  return ctx
    .insert('guide.lines', key, emptyLine(key), lines.at(-1)?.key ?? '')
    .set('guide.total', total)
    .set('guide.count', ctx.plural('lines', lines.length + 1, String(lines.length + 1)));
});

export const guideLineRemove = defineEvent(events.guideLineRemove, async ({ lines }, ctx) => {
  if (lines.length <= 1) return ctx.reject('VALIDATION', ctx.message('last'));
  const rest = lines.filter((l) => l.key !== ctx.param);
  const { total } = await priced(ctx, rest);
  return ctx.remove('guide.lines', ctx.param).set('guide.total', total).set('guide.count', ctx.plural('lines', rest.length, String(rest.length)));
});

export const guideLineChange = defineEvent(events.guideLineChange, async ({ lines }, ctx) => {
  const { amounts, total } = await priced(ctx, lines);
  return ctx.item('guide.lines', ctx.param, { amount: amounts.get(ctx.param) ?? 0 }).set('guide.total', total);
});

export const guideSubmit = defineEvent(events.guideSubmit, async ({ agency, date, lines }, ctx) => {
  const complete = agency !== '' && date !== '' && lines.length > 0 && lines.every((l) => l.product !== '' && /^[1-9]\d{0,3}$/.test(l.qty));
  if (!complete) return ctx.reject('VALIDATION', ctx.message('incomplete'));
  const guide = await guideOps.create(ctx.tx as Db, { userId: userOf(ctx), agencyId: agency, issued: date, lines: lines.map((l) => ({ product: l.product, qty: Number(l.qty) })) });
  // The form starts again: one empty line.
  return ctx
    .set('guide.lines', [emptyLine('l1')])
    .set('guide.total', 0)
    .set('guide.count', ctx.plural('lines', 1, '1'))
    .success('submitted', guide.number, agency.toUpperCase(), formatCents(guide.totalCents));
});

/* ── Agencias (Sprint 7) ──────────────────────────────────────────── */

const PAGE_SIZE = 10;
type AgencyRow = { id: string; code: string; name: string; city: string; active: boolean; flagged: boolean; balance_cents: number };
const agencyRow = (a: AgencyRow) => ({
  id: a.id,
  code: a.code,
  name: a.flagged ? `${a.name} ⚑` : a.name,
  city: a.city,
  state: a.active ? ('active' as const) : ('inactive' as const),
  stateLabel: a.active ? 'Activa' : 'Inactiva',
  balance: a.balance_cents,
  toggle: a.active ? 'Desactivar' : 'Activar',
  flag: a.flagged ? 'Desmarcar' : 'Marcar',
});

/** One page of the zone's agencies, its pager and its summary, and the page's version. */
async function agencyPage(ctx: { tx: unknown; session: { userId: string | null }; plural: (k: string, n: number, ...a: string[]) => unknown; message: (k: never, ...a: string[]) => unknown }, q: string, page: number) {
  const zone = zoneOf(ctx.session.userId) ?? '';
  const result = await agencyOps.page(ctx.tx as Db, { zone, q, page, size: PAGE_SIZE });
  const pages = Math.max(1, Math.ceil(result.total / PAGE_SIZE));
  return {
    version: result.version,
    values: {
      'agencies.rows': result.rows.map(agencyRow),
      'agencies.pages': Array.from({ length: Math.min(pages, 12) }, (_, i) => ({ id: `p${i + 1}`, label: String(i + 1) })),
      // No result is its own message (it names the search), not a plural variant of the count.
      'agencies.summary': result.total === 0 ? ctx.message('found.zero' as never, q) : ctx.plural('found', result.total, String(result.total), String(page), String(pages)),
    },
    pages,
  };
}

export const agenciesLoad = defineLoad(views.agencies, async (ctx) => {
  const { version, values } = await agencyPage(ctx as never, '', 1);
  return ctx.snapshot(version, { ...(values as object), 'agencies.detail': '' });
});

export const agenciesSearch = defineEvent(events.agenciesSearch, async ({ q }, ctx) => {
  const { version, values } = await agencyPage(ctx as never, q.trim().slice(0, 40), 1);
  return ctx.set('agencies.rows', values['agencies.rows']).set('agencies.pages', values['agencies.pages']).set('agencies.summary', values['agencies.summary'] as never).version(version);
});

export const agenciesPage = defineEvent(events.agenciesPage, async ({ q }, ctx) => {
  const page = Number(/^p(\d{1,2})$/.exec(ctx.param)?.[1] ?? 0);
  const query = q.trim().slice(0, 40);
  const { version, values, pages } = await agencyPage(ctx as never, query, Math.max(1, page));
  if (page < 1 || page > pages) return ctx.reject('NOT_FOUND', 'Página no disponible.');
  return ctx.set('agencies.rows', values['agencies.rows']).set('agencies.pages', values['agencies.pages']).set('agencies.summary', values['agencies.summary'] as never).version(version);
});

export const agencyShow = defineEvent(events.agencyShow, async (_input, ctx) => {
  const a = await agencyOps.get(ctx.tx as Db, ctx.param);
  if (!a) return ctx.reject('FORBIDDEN', 'Acción no permitida.');
  return ctx.set('agencies.detail', ctx.message('detail', a.name, a.code, a.city, formatCents(a.balance_cents), a.active ? 'activa' : 'inactiva'));
});

// The agencies view's version is the highest of its rows: a row may be older than it, never newer.
const agencyLock = { lock: (ctx: { tx: unknown; param: string | undefined }) => agencyOps.lock(ctx.tx as Db, ctx.param as string), compare: 'not-newer' as const };

export const agencyToggle = defineEvent(
  events.agencyToggle,
  async (_input, ctx) => {
    const a = await agencyOps.toggle(ctx.tx as Db, ctx.param);
    return ctx
      .item('agencies.rows', a.id, agencyRow(a))
      .success('toggled', a.code, a.active ? 'activada' : 'desactivada')
      .version(a.version);
  },
  agencyLock,
);

export const agencyFlag = defineEvent(
  events.agencyFlag,
  async (_input, ctx) => {
    const a = await agencyOps.flag(ctx.tx as Db, ctx.param);
    return ctx
      .item('agencies.rows', a.id, agencyRow(a))
      .success('flagged', a.code, a.flagged ? 'marcada para revisión' : 'sin marca')
      .version(a.version);
  },
  agencyLock,
);

/* ── Cobranza (Sprint 7; built in es and en from the same contract view) ── */

const YEARS = [2025, 2026];
const DAY = new Date(REFERENCE_DATE_MS).toISOString().slice(0, 10);

async function cobranzaYear(ctx: { tx: unknown; session: { userId: string | null }; plural: (k: string, n: number, ...a: string[]) => unknown }, year: number) {
  const data = await collectionOps.year(ctx.tx as Db, zoneOf(ctx.session.userId) ?? '', year);
  return {
    version: data.version,
    values: {
      'cobranza.months': data.months,
      'cobranza.max': data.max,
      'cobranza.total': data.total,
      'cobranza.updated': DAY,
      'cobranza.summary': ctx.plural('agencies', data.count, String(data.count), String(year)),
      'cobranza.agencies': data.top.map((a) => ({ id: a.id, name: a.name, amount: a.total, scale: data.topMax, shown: a.total })),
      'cobranza.periods': YEARS.map((y) => ({ id: `y${y}`, label: String(y) })),
    },
  };
}

export const cobranzaLoad = defineLoad(views.cobranza, async (ctx) => {
  const { version, values } = await cobranzaYear(ctx as never, 2026);
  return ctx.snapshot(version, values as never);
});

export const cobranzaPeriod = defineEvent(events.cobranzaPeriod, async (_input, ctx) => {
  const year = Number(/^y(\d{4})$/.exec(ctx.param)?.[1] ?? 0);
  if (!YEARS.includes(year)) return ctx.reject('NOT_FOUND', ctx.message('period'));
  const { version, values } = await cobranzaYear(ctx as never, year);
  let changes = ctx.version(version);
  for (const [path, value] of Object.entries(values)) changes = changes.set(path as never, value as never);
  return changes;
});

/* ── Sprint 8: Scenario B (dashboard) and Scenario C (/transactions) ── */
// Data and rules: examples/shared/server/ledger.mjs (one statement per read, versions per row);
// texts: examples/shared/ledger/SPEC.md (the same in every implementation).

const STATUS_LABEL = { posted: 'Registrado', pending: 'Pendiente' } as const;
const count = (n: number) => n.toLocaleString('en-US');
const movementItem = (m: { id: string; bookedOn: string; description: string; category: string; amountCents: number; status: 'posted' | 'pending' }) => ({
  id: m.id,
  date: formatLedgerDate(m.bookedOn),
  description: m.description,
  category: m.category,
  amount: m.amountCents,
  // The server decides the amount's direction and the badge's state; the template has their classes.
  flow: m.amountCents > 0 ? 'in' : 'out',
  status: STATUS_LABEL[m.status],
  state: m.status,
});

type Dash = Awaited<ReturnType<typeof ledgerOps.dashboard>>;
const kpiValues = (ctx: { plural: (k: string, n: number, ...a: string[]) => unknown }, d: Dash) => ({
  'dashboard.caption': ctx.plural('caption', d.kpis.count, count(d.kpis.count)),
  'dashboard.income': d.kpis.incomeCents,
  'dashboard.spend': d.kpis.spendCents,
  'dashboard.net': d.kpis.netCents,
});
const recentValue = (d: Dash) => d.recent.rows.map(movementItem);
// The chart: each section's amount and the scale (the largest section, at least 1), from the same
// statement; the SVG engine draws the proportion.
const sectionsValue = (d: Dash) =>
  d.chart.sections.map((s, i) => ({ id: `c${i + 1}`, name: s.category, amount: s.cents, scale: Math.max(1, d.chart.maxCents), shown: s.cents }));

export const dashboardLoad = defineLoad(views.dashboard, async (ctx) => {
  const d = await ledgerOps.dashboard(ctx.tx as Db, userOf(ctx));
  return ctx.snapshot(d.version, { ...(kpiValues(ctx as never, d) as object), 'dashboard.recent': recentValue(d), 'dashboard.sections': sectionsValue(d) });
});

/**
 * The poll: only what changed since the version the page holds (`ctx.seen`), from ONE statement that
 * also says what the page shows at that version (ledgerOps.dashboard with `seen`): the KPIs whose
 * rows (tombstones included, Sprint 9) are newer; the recent movements as item operations (new ones
 * inserted where they go, the ones pushed out, annulled or corrected removed); the chart's sections whose rows are newer (all of them only when the scale,
 * the largest section, moved). Nothing when nothing changed.
 */
export const dashboardRefresh = defineEvent(events.dashboardRefresh, async (_input, ctx) => {
  const d = await ledgerOps.dashboard(ctx.tx as Db, userOf(ctx), { seen: ctx.seen });
  let changes = ctx.version(d.version);
  const k = kpiValues(ctx as never, d);
  // The month's rows feed the count and the net; income rows the income; spending rows the spending.
  if (d.kpis.version > ctx.seen) changes = changes.set('dashboard.caption', k['dashboard.caption'] as never).set('dashboard.net', k['dashboard.net']);
  if (d.kpis.incomeVersion > ctx.seen) changes = changes.set('dashboard.income', k['dashboard.income']);
  if (d.kpis.spendVersion > ctx.seen) changes = changes.set('dashboard.spend', k['dashboard.spend']);
  // Sprint 9 (ADR-043): from what the page showed at its version (`before`: rows created by then and
  // not annulled by then) to the live list: annulled or corrected movements removed, new ones
  // inserted where they go. No longer exact only for an append-only ledger.
  if (d.recent.version > ctx.seen) changes = changes.sync('dashboard.recent', d.recent.before, d.recent.rows.map((row) => ({ key: row.id, version: row.version, fields: movementItem(row) as never })), ctx.seen);
  const scaleMoved = d.chart.maxCents !== d.chart.maxBefore;
  sectionsValue(d).forEach((section, i) => {
    if (scaleMoved || (d.chart.sections[i]?.version ?? 0) > ctx.seen) changes = changes.item('dashboard.sections', section.id, section as never);
  });
  return changes;
});

const CATEGORY_KEYS = CATEGORIES.map((_c, i) => `c${i + 1}`);
const categoryOptions = [{ key: 'all', label: 'Todas las categorías' }, ...CATEGORIES.map((c, i) => ({ key: CATEGORY_KEYS[i] as string, label: c }))];
const sortOptions = Object.entries(SORT_LABELS).map(([key, label]) => ({ key, label }));
/** A select's value → the closed list's value (anything else falls back to the default). */
const categoryOf = (key: string) => CATEGORIES[CATEGORY_KEYS.indexOf(key)] ?? '';

async function transactionsPage(ctx: { tx: unknown; session: { userId: string | null }; plural: (k: string, n: number, ...a: string[]) => unknown }, query: { q: string; category: string; sort: string; page: number }) {
  const p = await ledgerOps.transactions(ctx.tx as Db, userOf(ctx), query);
  return {
    version: p.version,
    values: {
      'transactions.rows': p.rows.map(movementItem),
      'transactions.summary': ctx.plural('summary', p.total, count(p.total), String(p.page), String(p.pages)),
      // The page each button asks for is in its key; the server says when one is unavailable.
      'transactions.pager': [
        { id: `a${Math.max(1, p.page - 1)}`, label: 'Anterior', disabled: p.page <= 1 },
        { id: `b${Math.min(p.pages, p.page + 1)}`, label: 'Siguiente', disabled: p.page >= p.pages },
      ],
    },
  };
}

export const transactionsLoad = defineLoad(views.transactions, async (ctx) => {
  const { version, values } = await transactionsPage(ctx as never, { q: '', category: '', sort: DEFAULT_SORT, page: 1 });
  return ctx.snapshot(version, { ...(values as object), 'transactions.categories': categoryOptions, 'transactions.sorts': sortOptions });
});

const setPage = <C extends { set: (path: never, value: never) => C; version: (v: number) => C }>(ctx: C, { version, values }: Awaited<ReturnType<typeof transactionsPage>>) =>
  ctx
    .set('transactions.rows' as never, values['transactions.rows'] as never)
    .set('transactions.summary' as never, values['transactions.summary'] as never)
    .set('transactions.pager' as never, values['transactions.pager'] as never)
    .version(version);

export const transactionsApply = defineEvent(events.transactionsApply, async ({ q, category, sort }, ctx) =>
  setPage(ctx as never, await transactionsPage(ctx as never, { q, category: categoryOf(category), sort, page: 1 })),
);

export const transactionsPageEvent = defineEvent(events.transactionsPage, async ({ q, category, sort }, ctx) => {
  const page = Number(/^[ab](\d{1,4})$/.exec(ctx.param)?.[1] ?? 0);
  if (page < 1) return ctx.reject('NOT_FOUND', 'Página no disponible.');
  return setPage(ctx as never, await transactionsPage(ctx as never, { q, category: categoryOf(category), sort, page }));
});

/* ── Sprint 9: corrections (ADR-043, H-TOMBSTONE) ── */

type Latest = Awaited<ReturnType<typeof ledgerOps.latest>>;
const correctionItem = (m: Latest['rows'][number]) => ({ id: m.id, date: formatLedgerDate(m.bookedOn), description: m.description, category: m.category, amount: m.amountCents, flow: m.amountCents > 0 ? ('in' as const) : ('out' as const) });
const versioned = (l: Latest) => l.rows.map((m) => ({ key: m.id, version: m.version, fields: correctionItem(m) }));
const latestSummary = (ctx: { plural: (k: string, n: number, ...a: string[]) => unknown }, l: Latest) => ctx.plural('summary', l.rows.length, String(l.rows.length));

export const correctionsLoad = defineLoad(views.corrections, async (ctx) => {
  const l = await ledgerOps.latest(ctx.tx as Db, userOf(ctx));
  return ctx.snapshot(l.version, { 'corrections.rows': l.rows.map(correctionItem), 'corrections.summary': latestSummary(ctx as never, l) as never });
});

// The movement itself is locked; its version may be older than the page's, never newer (another tab
// annulled or corrected it after this page was read: STATE_CONFLICT, the page refreshes).
const movementLock = {
  lock: (ctx: { tx: unknown; session: { userId: string | null }; param: string | undefined }) => ledgerOps.lock(ctx.tx as Db, userOf(ctx), ctx.param as string),
  compare: 'not-newer' as const,
};

export const movementVoid = defineEvent(
  events.movementVoid,
  async (_input, ctx) => {
    const was = (await ledgerOps.latest(ctx.tx as Db, userOf(ctx))).rows.find((m) => m.id === ctx.param);
    const done = await ledgerOps.void(ctx.tx as Db, userOf(ctx), ctx.param);
    if (!done) return ctx.reject('VALIDATION', 'El movimiento ya no está disponible.');
    // What the page showed at its version → what is there now (this annulment and anything else).
    const l = await ledgerOps.latest(ctx.tx as Db, userOf(ctx), { seen: ctx.seen });
    return ctx.sync('corrections.rows', l.before, versioned(l), ctx.seen).set('corrections.summary', latestSummary(ctx as never, l) as never).success('voided', was?.description ?? ctx.param, formatCents(was?.amountCents ?? 0)).version(l.version);
  },
  movementLock,
);

export const movementCorrect = defineEvent(
  events.movementCorrect,
  async ({ amount }, ctx) => {
    const cents = parseAmountToCents(amount);
    if (cents === null || cents === 0) return ctx.reject('VALIDATION', 'Ingresa un monto válido con hasta dos decimales.');
    const current = await ledgerOps.latest(ctx.tx as Db, userOf(ctx));
    // The correction keeps the movement's direction (a spending stays a spending).
    const was = current.rows.find((m) => m.id === ctx.param);
    const sign = was && was.amountCents < 0 ? -1 : 1;
    const done = await ledgerOps.correct(ctx.tx as Db, userOf(ctx), ctx.param, { amountCents: sign * cents });
    if (!done) return ctx.reject('VALIDATION', 'El movimiento ya no está disponible.');
    const l = await ledgerOps.latest(ctx.tx as Db, userOf(ctx), { seen: ctx.seen });
    return ctx.sync('corrections.rows', l.before, versioned(l), ctx.seen).set('corrections.summary', latestSummary(ctx as never, l) as never).success('corrected', ctx.param, formatCents(sign * cents)).version(l.version);
  },
  movementLock,
);

