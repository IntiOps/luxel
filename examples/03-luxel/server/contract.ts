// The server contract the compiler checks views against and generates the handlers' types from
// (.luxel/server.ts): what state each view can show (state paths), which events the server
// handles and who may send each one (Sprint 7: mandatory policies, deny by default), and the
// messages it sends as compiled templates (VSA 0.6). Server-side names: none of the paths, event
// handlers or message keys is published; the templates are public text.
import { allow, collection, date, defineContract, LOCAL, money, number, numbers, options, publicEvent, publicLoad, quantity, status, text, value } from '@luxel-framework/compiler/config';
import { TEMPLATES } from '../../shared/device-panel/text.mjs';

// The lab's roles (examples/shared/server/roles.mjs): demo is customer + operator, demo2 is
// customer + reader.
const CUSTOMER = ['customer'];
const OPERATOR = ['operator'];
const READERS = ['reader', 'operator'];
// Sprint 12 (SEC-S12): who may load each page. Every lab user may open every page; what each one may
// do is decided per event (and its data per scope).
const ANY_USER = ['customer', 'operator', 'reader'];

// Sprint 7 views (inspired by the pilot application): one source of truth for the cobranza view in both languages.
const cobranza = {
  subject: 'none', // Period changes only read the report.
  load: allow(ANY_USER),
  state: {
    cobranza: {
      // A fixed 12-column chart: the values and their maximum, both from one PostgreSQL query.
      months: numbers({ min: 0, max: 1_000_000_000_00, length: 12 }),
      max: number({ min: 1, max: 1_000_000_000_00 }),
      total: money(),
      updated: date(),
      summary: text(),
      // A variable number of bars (1–10): each with the same scale (the top agency's amount).
      agencies: collection({ key: 'id', fields: { name: text(), amount: number({ min: 0, max: 1_000_000_000_00 }), scale: number({ min: 1, max: 1_000_000_000_00 }), shown: money() } }),
      periods: collection({ key: 'id', fields: { label: text() } }),
    },
  },
  events: {
    'cobranza.period': allow(READERS, { effect: 'read', refs: { param: LOCAL } }),
  },
  messages: {
    'agencies.one': '{0} agencia con cobranza en {1}',
    'agencies.other': '{0} agencias con cobranza en {1}',
    period: 'Periodo no disponible.',
    // Sprint 7 (i18n): the framework's own refusals as keys, so the client fills them in the page's
    // language; the server never sends a phrase for this view.
    'luxel.unsupported': 'Evento no soportado por la vista.',
    'luxel.conflict': 'La vista cambió. Vuelve a cargar el estado.',
    'luxel.mismatch': 'El eventId ya se usó con otra solicitud.',
    'luxel.forbidden': 'Acción no permitida.',
    'luxel.invalid': 'Revisa los datos ingresados.',
  },
} as const;

export default defineContract({
  login: {
    subject: 'none', // Sign-in checks credentials and opens a session.
    // P4 (ADR-068): a sign-in is per (anonymous) session.
    lockScope: 'user',
    load: publicLoad(),
    state: {},
    events: { 'session.login': publicEvent({ target: 'own' }) },
  },
  'secure-transfer': {
    subject: 'none', // Transfers debit the authenticated account and use the submitted recipient.
    lockScope: 'user',
    load: allow(ANY_USER),
    state: { account: { balance: money() } },
    events: { 'transfer.submit': allow(CUSTOMER, { target: 'own' }) },
    messages: {
      paymentAuthorized: 'Pago de {0} a {1} autorizado. Nuevo saldo: {2}. Referencia {3}',
    },
  },
  'device-panel': {
    subject: { kind: 'device' }, // Restart acts on the panel selection; select names a new destination.
    lockScope: 'user',
    load: allow(ANY_USER),
    state: {
      panel: {
        summary: text(),
        selected: text(),
        restart: collection({ key: 'id', fields: { label: text() } }),
        devices: collection({ key: 'id', fields: { label: text() } }),
      },
    },
    events: {
      // The device id is re-checked against the session's panel (object authorization).
      'device.select': allow(CUSTOMER, { target: 'select', refs: { param: 'device' } }),
      'device.restart': allow(CUSTOMER, { target: 'subject', refs: { param: 'device' } }),
    },
    // One source with 05-htmx (examples/shared/device-panel/text.mjs).
    messages: TEMPLATES,
  },
  // "Guía de remisión" (the pilot application guias/nueva): header with a searchable agency select and a date,
  // 1–50 lines with a product select and a quantity, the total computed by the server, and an
  // idempotent submit of every line.
  guide: {
    subject: 'none', // Submit creates a guide from its submitted fields and scoped rows.
    lockScope: 'user',
    load: allow(ANY_USER),
    state: {
      guide: {
        agencies: options({ max: 20 }),
        products: options({ max: 30 }),
        lines: collection({ key: 'id', fields: { product: value(), qty: value(), amount: money() } }),
        total: money(),
        count: text(),
      },
    },
    events: {
      'guide.agency-search': allow(OPERATOR, { effect: 'read' }),
      'guide.line-add': allow(OPERATOR, { effect: 'read', refs: { 'lines.product': 'product' } }),
      'guide.line-remove': allow(OPERATOR, { effect: 'read', refs: { param: LOCAL, 'lines.product': 'product' } }),
      'guide.line-change': allow(OPERATOR, { effect: 'read', refs: { param: LOCAL, 'lines.product': 'product' } }),
      'guide.submit': allow(OPERATOR, { target: 'own', refs: { agency: 'agency', 'lines.product': 'product' } }),
    },
    messages: {
      submitted: 'Guía {0} registrada para {1}: {2}.',
      'lines.one': '{0} línea',
      'lines.other': '{0} líneas',
      incomplete: 'Completa la agencia, la fecha y el producto y la cantidad de cada línea.',
      full: 'La guía ya tiene el máximo de {0} líneas.',
      last: 'La guía necesita al menos una línea.',
    },
  },
  // "Agencias": a table paginated and searched on the server, three actions per row.
  agencies: {
    subject: 'none', // Writes name the agency in the clicked row.
    // P4 (ADR-068): the agencies are shared by every user of the view.
    lockScope: 'view',
    load: allow(ANY_USER),
    state: {
      agencies: {
        rows: collection({
          key: 'id',
          fields: { code: text(), name: text(), city: text(), state: status(['active', 'inactive']), stateLabel: text(), balance: money(), toggle: text(), flag: text() },
        }),
        pages: collection({ key: 'id', fields: { label: text() } }),
        summary: text(),
        detail: text(),
      },
    },
    events: {
      'agencies.search': allow(READERS, { effect: 'read' }),
      'agencies.page': allow(READERS, { effect: 'read', refs: { param: LOCAL } }),
      'agency.show': allow(READERS, { effect: 'read', refs: { param: 'agency' } }),
      'agency.toggle': allow(OPERATOR, { target: 'own', refs: { param: 'agency' } }),
      'agency.flag': allow(OPERATOR, { target: 'own', refs: { param: 'agency' } }),
    },
    messages: {
      'found.zero': 'Ninguna agencia coincide con «{0}».',
      'found.one': '{0} agencia · página {1} de {2}',
      'found.other': '{0} agencias · página {1} de {2}',
      detail: '{0} ({1}) · {2} · saldo {3} · {4}',
      toggled: 'Agencia {0}: {1}.',
      flagged: 'Agencia {0}: {1}.',
    },
  },
  cobranza,
  // Sprint 8, Scenario B: the dashboard (KPIs, recent movements, spending by category). Its data
  // changes on the server; `dashboard.refresh` (the view's polling action) answers with the zones
  // whose version is newer than the page's (examples/shared/ledger/SPEC.md).
  dashboard: {
    subject: 'none', // Refresh reads the account data.
    load: allow(ANY_USER),
    state: {
      dashboard: {
        caption: text(),
        income: money(),
        spend: money(),
        net: money(),
        recent: collection({ key: 'id', fields: { date: text(), description: text(), category: text(), amount: money(), flow: status(['in', 'out']), status: text(), state: status(['posted', 'pending']) } }),
        sections: collection({ key: 'id', fields: { name: text(), amount: number({ min: 0, max: 1_000_000_000_00 }), scale: number({ min: 1, max: 1_000_000_000_00 }), shown: money() } }),
      },
    },
    events: {
      'dashboard.refresh': allow(CUSTOMER, { effect: 'read' }),
    },
    messages: {
      'caption.one': '{0} movimiento en noviembre de 2026',
      'caption.other': '{0} movimientos en noviembre de 2026',
    },
  },
  // Sprint 8, Scenario C: 10 000 movements, paginated (50), searched, filtered and sorted on the
  // server; the category and the sort are values of closed lists (the selects' options).
  transactions: {
    subject: 'none', // Filters and pages are read-only.
    load: allow(ANY_USER),
    state: {
      transactions: {
        categories: options({ max: 9 }),
        sorts: options({ max: 5 }),
        rows: collection({ key: 'id', fields: { date: text(), description: text(), category: text(), amount: money(), flow: status(['in', 'out']), status: text(), state: status(['posted', 'pending']) } }),
        pager: collection({ key: 'id', fields: { label: text() } }),
        summary: text(),
      },
    },
    events: {
      'transactions.apply': allow(CUSTOMER, { effect: 'read', refs: { category: LOCAL, sort: LOCAL } }),
      'transactions.page': allow(CUSTOMER, { effect: 'read', refs: { param: LOCAL, category: LOCAL, sort: LOCAL } }),
    },
    messages: {
      'summary.one': '{0} movimiento · página {1} de {2}',
      'summary.other': '{0} movimientos · página {1} de {2}',
    },
  },
  // Sprint 9 (ADR-043, H-TOMBSTONE): annul or correct one of the latest movements. Each answer
  // brings the list from what the page showed at its version to what it is now (removals, inserts),
  // whatever other tabs or the server changed meanwhile. A movement of another user is refused.
  corrections: {
    subject: 'none', // Writes operate on the scoped movement key.
    lockScope: 'user',
    load: allow(ANY_USER),
    state: {
      corrections: {
        rows: collection({ key: 'id', fields: { date: text(), description: text(), category: text(), amount: money(), flow: status(['in', 'out']) } }),
        summary: text(),
      },
    },
    events: {
      'movement.void': allow(CUSTOMER, { target: 'own', refs: { param: 'movement' } }),
      'movement.correct': allow(CUSTOMER, { target: 'own', refs: { param: 'movement' } }),
    },
    messages: {
      voided: 'Movimiento anulado: {0} ({1}).',
      corrected: 'Movimiento corregido: {0}, ahora {1}.',
      'summary.one': 'Último movimiento',
      'summary.other': 'Últimos {0} movimientos',
    },
  },
});
