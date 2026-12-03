// The server side of your views: defineLoad reads a view's state, defineEvent handles an event.
// Handlers work with state paths and message keys from server/contract.ts; the framework turns them
// into slot updates. Authorization (the contract's policies and the scope of every id),
// idempotency, the transaction and the version check are the framework's. Every value the page
// shows is computed HERE: totals, pages, dates, labels. The browser computes nothing.
import { defineEvent, defineLoad, events, views } from '../.luxel/server.js';
import { contactOps } from './contacts.mjs';
import { checkCredentials } from './users.mjs';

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
