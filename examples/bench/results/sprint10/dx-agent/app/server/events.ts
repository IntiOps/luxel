// The server side of your views: defineLoad reads a view's state, defineEvent handles an event.
// Handlers work with state paths and message keys from server/contract.ts; the framework turns them
// into slot updates. Authorization (the contract's policies and the scope of every id),
// idempotency, the transaction and the version check are the framework's. Every value the page
// shows is computed HERE: totals, pages, dates, labels. The browser computes nothing.
import { defineEvent, defineLoad, events, views } from '../.aegis/server.js';
import { contactOps } from './contacts.mjs';
import { purchaseOps, supplierOps } from './suppliers.mjs';
import { checkCredentials } from './users.mjs';
import { formatMoney } from './money.mjs';

const PAGE_SIZE = 5;
const EMAIL = /^[^\s@]{1,64}@[^\s@]{1,190}\.[^\s@]{2,24}$/;
const DAY = new Intl.DateTimeFormat('en-GB', { day: '2-digit', month: 'short', year: 'numeric', timeZone: 'UTC' });

/* ── Sign in ──────────────────────────────────────────────────────── */

export const login = defineEvent(events.sessionLogin, async ({ username, password }, ctx) => {
  if (username.trim() === '' || password === '') return ctx.reject('VALIDATION', ctx.message('missing'));
  const user = await checkCredentials(username, password);
  if (!user) return ctx.reject('VALIDATION', ctx.message('invalid'));
  // The framework opens a new session (new id and CSRF token) and sets the HttpOnly cookie.
  return ctx.signIn({ userId: user.id, roles: ['user'], displayName: user.name }).navigate('contacts');
});

/* ── Contacts ─────────────────────────────────────────────────────── */

type Ctx = { session: { userId: string | null }; message: (key: 'empty') => unknown; plural: (key: string, count: number, ...args: string[]) => unknown };

/** One page of the user's contacts, its pager and its summary, with the version they were read at. */
function contactPage(ctx: Ctx, page: number) {
  const { rows, total, version } = contactOps.page(ctx.session.userId as string, page, PAGE_SIZE);
  const pages = Math.max(1, Math.ceil(total / PAGE_SIZE));
  return {
    version,
    pages,
    rows: rows.map((c: { id: string; name: string; email: string; addedAt: number }) => ({ id: c.id, name: c.name, email: c.email, added: DAY.format(c.addedAt) })),
    pager: Array.from({ length: Math.min(pages, 10) }, (_, i) => ({ id: `p${i + 1}`, label: String(i + 1) })),
    summary: total === 0 ? ctx.message('empty') : ctx.plural('summary', total, String(total), String(page), String(pages)),
  };
}

export const contactsLoad = defineLoad(views.contacts, async (ctx) => {
  const p = contactPage(ctx as Ctx, 1);
  return ctx.snapshot(p.version, { 'contacts.rows': p.rows, 'contacts.pages': p.pager, 'contacts.summary': p.summary as never });
});

export const contactsPage = defineEvent(events.contactsPage, async (_input, ctx) => {
  const page = Number(/^p(\d{1,2})$/.exec(ctx.param)?.[1] ?? 0);
  const p = contactPage(ctx as Ctx, Math.max(1, page));
  if (page < 1 || page > p.pages) return ctx.reject('NOT_FOUND', 'Page not available.');
  return ctx.set('contacts.rows', p.rows).set('contacts.pages', p.pager).set('contacts.summary', p.summary as never).version(p.version);
});

export const contactAdd = defineEvent(events.contactAdd, async ({ name, email }, ctx) => {
  // Validation is the server's: the page only shows the message.
  const cleanName = name.trim();
  const cleanEmail = email.trim().toLowerCase();
  if (cleanName.length < 1 || cleanName.length > 60) return ctx.reject('VALIDATION', ctx.message('nameInvalid'));
  if (!EMAIL.test(cleanEmail)) return ctx.reject('VALIDATION', ctx.message('emailInvalid'));
  contactOps.add(ctx.session.userId as string, { name: cleanName, email: cleanEmail, addedAt: Date.now() });
  const p = contactPage(ctx as Ctx, 1);
  return ctx
    .set('contacts.rows', p.rows)
    .set('contacts.pages', p.pager)
    .set('contacts.summary', p.summary as never)
    .success('added', cleanName)
    .version(p.version);
});

export const contactRemove = defineEvent(events.contactRemove, async (_input, ctx) => {
  // ctx.param is one of this user's contacts: the scope function checked it before this runs.
  contactOps.remove(ctx.session.userId as string, ctx.param);
  const p = contactPage(ctx as Ctx, 1);
  return ctx.set('contacts.rows', p.rows).set('contacts.pages', p.pager).set('contacts.summary', p.summary as never).success('removed').version(p.version);
});

export const logout = defineEvent(events.sessionLogout, async (_input, ctx) => ctx.signOut().navigate('login'));

/* ── Suppliers: registration ──────────────────────────────────────── */

const TAX_ID = /^\d{11}$/;
const MAX_CREDIT_CENTS = 100_000_00;

/** "1500.5" or "1500.50" → 150050 cents; anything else → null. No float arithmetic. */
function parseCents(text: string): number | null {
  const match = /^(\d{1,9})(?:\.(\d{1,2}))?$/.exec(text.trim());
  if (!match) return null;
  return Number(match[1]) * 100 + Number((match[2] ?? '').padEnd(2, '0'));
}

export const supplierRegister = defineEvent(events.supplierRegister, async ({ name, taxid, email, credit }, ctx) => {
  const cleanName = name.trim();
  const cleanTaxId = taxid.trim();
  const cleanEmail = email.trim().toLowerCase();
  const creditCents = parseCents(credit);
  if (cleanName.length < 2 || cleanName.length > 80) return ctx.reject('VALIDATION', ctx.message('nameInvalid'));
  if (!TAX_ID.test(cleanTaxId)) return ctx.reject('VALIDATION', ctx.message('taxIdInvalid'));
  if (!EMAIL.test(cleanEmail)) return ctx.reject('VALIDATION', ctx.message('emailInvalid'));
  if (creditCents === null || creditCents <= 0 || creditCents > MAX_CREDIT_CENTS) return ctx.reject('VALIDATION', ctx.message('creditInvalid'));
  supplierOps.add(ctx.session.userId as string, { name: cleanName, taxId: cleanTaxId, email: cleanEmail, creditCents });
  return ctx.success('registered', cleanName);
});

/* ── Suppliers: table ─────────────────────────────────────────────── */

const SUPPLIER_PAGE_SIZE = 5;
const PAGER_WINDOW = 10;

type Supplier = { id: string; name: string; taxId: string; creditCents: number; active: boolean };
type SupplierCtx = {
  session: { userId: string | null };
  message: (key: 'none' | 'empty', ...args: string[]) => unknown;
  plural: (key: string, count: number, ...args: string[]) => unknown;
};

// The page each user last saw, so a delete re-reads that page (the search travels with the event).
const lastSupplierPage = new Map<string, number>();

function supplierRow(s: Supplier) {
  return {
    id: s.id,
    name: s.name,
    taxId: s.taxId,
    credit: s.creditCents,
    state: s.active ? ('active' as const) : ('inactive' as const),
    stateLabel: s.active ? 'Active' : 'Inactive',
  };
}

/** One page of the user's suppliers matching `q`, its pager and its summary, with their version. */
function supplierPage(ctx: SupplierCtx, q: string, page: number) {
  const userId = ctx.session.userId as string;
  const r = supplierOps.page(userId, q, page, SUPPLIER_PAGE_SIZE);
  lastSupplierPage.set(userId, r.page);
  // A window of up to 10 page numbers around the current page, between Previous and Next.
  const first = Math.max(1, Math.min(r.page - Math.floor(PAGER_WINDOW / 2), r.pages - PAGER_WINDOW + 1));
  const last = Math.min(r.pages, first + PAGER_WINDOW - 1);
  const numbers = Array.from({ length: last - first + 1 }, (_, i) => ({ id: `p${first + i}`, label: String(first + i), disabled: first + i === r.page }));
  const pager = [
    { id: `a${Math.max(1, r.page - 1)}`, label: 'Previous', disabled: r.page <= 1 },
    ...numbers,
    { id: `b${Math.min(r.pages, r.page + 1)}`, label: 'Next', disabled: r.page >= r.pages },
  ];
  const summary =
    r.total === 0
      ? q.trim() === '' ? ctx.message('empty') : ctx.message('none', q.trim())
      : ctx.plural('summary', r.total, String(r.total), String(r.page), String(r.pages));
  return { version: r.version, pages: r.pages, rows: (r.rows as Supplier[]).map(supplierRow), pager, summary };
}

export const suppliersLoad = defineLoad(views.suppliers, async (ctx) => {
  const p = supplierPage(ctx as SupplierCtx, '', 1);
  return ctx.snapshot(p.version, {
    'suppliers.rows': p.rows,
    'suppliers.pages': p.pager,
    'suppliers.summary': p.summary as never,
  });
});

export const suppliersSearch = defineEvent(events.suppliersSearch, async ({ q }, ctx) => {
  const p = supplierPage(ctx as SupplierCtx, q, 1);
  return ctx.set('suppliers.rows', p.rows).set('suppliers.pages', p.pager).set('suppliers.summary', p.summary as never).version(p.version);
});

export const suppliersPage = defineEvent(events.suppliersPage, async ({ q }, ctx) => {
  const page = Number(/^[pab](\d{1,4})$/.exec(ctx.param)?.[1] ?? 0);
  const p = supplierPage(ctx as SupplierCtx, q, Math.max(1, page));
  if (page < 1 || page > p.pages) return ctx.reject('NOT_FOUND', ctx.message('pageMissing'));
  return ctx.set('suppliers.rows', p.rows).set('suppliers.pages', p.pager).set('suppliers.summary', p.summary as never).version(p.version);
});

/** Activate or deactivate one supplier; only that row changes, so the page and search stay. */
function setSupplierActive(ctx: { session: { userId: string | null }; param: string }, active: boolean) {
  // ctx.param is one of this user's suppliers: the scope function checked it before this runs.
  const done = supplierOps.setActive(ctx.session.userId as string, ctx.param, active);
  if (!done) return null;
  const { id, ...fields } = supplierRow(done.supplier as Supplier);
  return { id, fields, name: done.supplier.name as string, version: done.version as number };
}

export const supplierActivate = defineEvent(events.supplierActivate, async (_input, ctx) => {
  const r = setSupplierActive(ctx, true);
  if (!r) return ctx.reject('NOT_FOUND', 'The supplier is no longer available.');
  return ctx.item('suppliers.rows', r.id, r.fields).success('activated', r.name).version(r.version);
});

export const supplierDeactivate = defineEvent(events.supplierDeactivate, async (_input, ctx) => {
  const r = setSupplierActive(ctx, false);
  if (!r) return ctx.reject('NOT_FOUND', 'The supplier is no longer available.');
  return ctx.item('suppliers.rows', r.id, r.fields).success('deactivated', r.name).version(r.version);
});

export const supplierDelete = defineEvent(events.supplierDelete, async ({ q }, ctx) => {
  const userId = ctx.session.userId as string;
  const gone = (supplierOps.page(userId, '', 1, 1_000_000).rows as Supplier[]).find((s) => s.id === ctx.param);
  supplierOps.remove(userId, ctx.param);
  const p = supplierPage(ctx as SupplierCtx, q, lastSupplierPage.get(userId) ?? 1);
  return ctx
    .set('suppliers.rows', p.rows)
    .set('suppliers.pages', p.pager)
    .set('suppliers.summary', p.summary as never)
    .success('deleted', gone?.name ?? '')
    .version(p.version);
});

/* ── Purchases chart ──────────────────────────────────────────────── */

const MONTH_NAMES = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const DEFAULT_YEAR = 2026;

/** One year's state: the chart's values and scale, the same values as rows, the total, the year switch. */
function purchaseYear(ctx: { message: (key: 'title', year: string) => unknown }, year: number) {
  const data = purchaseOps.year(year);
  if (!data) return null;
  return {
    'purchases.title': ctx.message('title', String(year)) as never,
    'purchases.months': data.months,
    'purchases.max': data.max,
    // A list of texts, not a table: 12 rows would exceed policies.pageSize (AEGIS-E048) as a table,
    // so each line is one server-formatted text, with the same money format the host uses.
    'purchases.rows': data.months.map((cents: number, i: number) => ({ id: `m${i + 1}`, line: `${MONTH_NAMES[i]}: ${formatMoney(cents)}` })),
    'purchases.total': data.total,
    'purchases.years': purchaseOps.years().map((y) => ({ id: `y${y}`, label: String(y), disabled: y === year })),
  };
}

export const purchasesLoad = defineLoad(views.purchases, async (ctx) => {
  const state = purchaseYear(ctx, DEFAULT_YEAR)!;
  return ctx.snapshot(0, state);
});

export const purchasesYear = defineEvent(events.purchasesYear, async (_input, ctx) => {
  const year = Number(/^y(\d{4})$/.exec(ctx.param)?.[1] ?? 0);
  const state = purchaseYear(ctx, year);
  if (!state) return ctx.reject('NOT_FOUND', ctx.message('yearMissing'));
  return ctx
    .set('purchases.title', state['purchases.title'])
    .set('purchases.months', state['purchases.months'])
    .set('purchases.max', state['purchases.max'])
    .set('purchases.rows', state['purchases.rows'])
    .set('purchases.total', state['purchases.total'])
    .set('purchases.years', state['purchases.years']);
});
