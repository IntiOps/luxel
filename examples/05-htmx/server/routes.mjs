// Baseline 5 (HTMX): every page is rendered on the server; the transfer form
// posts with hx-post and the server answers with the re-rendered card, which
// HTMX swaps in place. Same security controls as the JSON API (Origin, CSRF,
// session, size limit) and the same business.mjs for the money.
//
//   GET  /                  → 302 to /secure-transfer or /login
//   GET  /login             → login page (form posts to the shared POST /login)
//   GET  /secure-transfer   → Scenario A, 302 to /login without a session
//   POST /htmx/transfer     → the card as an HTML fragment
//   GET  /device-panel      → App D-mini (ADR-005), 302 to /login without a session
//   POST /htmx/devices/select, /htmx/devices/restart
//                           → out-of-band fragments with only what changed
//                             (server/device-panel.mjs)
//   Scenarios B and C (Sprint 8)  → server/ledger-routes.mjs
// Every fragment endpoint (transfer and devices) goes through the same guard
// (acceptFragmentPost) and every response through the same helpers (sendHtml,
// sendText, redirect).

import { randomBytes } from 'node:crypto';
import { useApiHeaders } from '../../shared/server/api-headers.mjs';
import { isSameOrigin } from '../../shared/server/api.mjs';
import { getTransferService, IDEMPOTENCY_KEY, parseAmountToCents } from '../../shared/server/business.mjs';
import { DEVICE_ID, getDeviceStore } from '../../shared/server/devices.mjs';
import { takeToken } from '../../shared/server/rate-limit.mjs';
import { createAnonymousSession, csrfMatches, getSession, sessionCookie } from '../../shared/server/session.mjs';
import { formatCents, renderDocument, renderLoginBody, renderSecureTransferCard } from '../../shared/scenario-a/render.mjs';
import { RESTART_PATH, renderCommandFragment, renderDevicePanel, renderErrorFragment, SELECT_PATH } from './device-panel.mjs';
import { createLedgerRoutes } from './ledger-routes.mjs';

const MAX_BODY_BYTES = 10_000;
const VARIANT = '05-htmx';
const NO_STORE = 'private, no-store';
const TRANSFER_DELAY_MS = Number(process.env.TRANSFER_LATENCY_MS ?? 400);

// Swap 400/409/422 fragments (validation and business errors render in the
// card); never swap 401/403/413/5xx (those carry no fragment).
// History is off: htmx would otherwise write to sessionStorage, and no page
// data may live in browser storage (same rule as every implementation).
const HTMX_CONFIG = JSON.stringify({
  historyEnabled: false,
  historyCacheSize: 0,
  // htmx would inject a <style> for its indicators; the CSP (style-src 'self') blocks it,
  // and styles.css already covers the in-flight state.
  includeIndicatorStyles: false,
  responseHandling: [
    { code: '204', swap: false },
    { code: '2..', swap: true },
    { code: '(400|409|422)', swap: true, error: false },
    { code: '...', swap: false, error: true },
  ],
});
const HEAD = `<meta name="htmx-config" content='${HTMX_CONFIG}'>`;
const DEVICES_HEAD = `<link rel="stylesheet" href="/static/devices.css">${HEAD}`;
const SCRIPTS = '<script src="/static/htmx.min.js"></script><script src="/static/network-errors.js"></script>';

// HTMX swaps HTML strings into the page, so Trusted Types cannot be required
// (an architectural limit of HTMX, reported as such). Everything else matches
// the strict policy of 01 and 04.
export const CSP = [
  "default-src 'none'",
  "script-src 'self'",
  "style-src 'self'",
  "img-src 'self'",
  "font-src 'self'",
  "connect-src 'self'",
  "base-uri 'none'",
  "form-action 'self'",
  "frame-ancestors 'none'",
  "object-src 'none'",
].join('; ');

// hx-disabled-elt disables the button and inputs while the request is in flight.
const FORM_ATTRIBUTES =
  'action="/htmx/transfer" hx-post="/htmx/transfer" hx-target="#secure-transfer" hx-swap="outerHTML" hx-disabled-elt="find button, find #recipient, find #amount"';

const newKey = () => randomBytes(16).toString('base64url');

/** Scenarios B and C, answered with this module's helpers (function declarations, hoisted). */
export const ledgerRoutes = createLedgerRoutes({ sendHtml, sendText, redirect, head: HEAD, csp: CSP, scripts: SCRIPTS, variant: VARIANT });

/**
 * What each page puts in its <head> for CSS, and the CSP that allows it. The original pages link
 * the shared stylesheets (device-panel adds devices.css). The Sprint 7 control variant 05-htmx-css
 * (server/routes-css.mjs, ADR-023) passes its own: the page's pruned CSS and the CSP with its hash.
 * @typedef {{ stylesheet?: string, head: string, csp: string }} PageStyle
 * @typedef {Record<'login' | 'secure-transfer' | 'device-panel', PageStyle> & import('./ledger-routes.mjs').LedgerStyles} PageStyles
 * @type {PageStyles}
 */
export const LINKED_STYLES = {
  login: { head: '', csp: CSP },
  'secure-transfer': { head: HEAD, csp: CSP },
  'device-panel': { head: DEVICES_HEAD, csp: CSP },
  ...ledgerRoutes.linkedStyles,
};
export { HEAD };

/** @param {import('node:http').ServerResponse} res @param {number} status @param {string} html @param {Record<string, string>} [headers] @param {string} [csp] */
function sendHtml(res, status, html, headers = {}, csp = CSP) {
  res.writeHead(status, {
    'Content-Type': 'text/html; charset=utf-8',
    'Content-Length': Buffer.byteLength(html),
    'Cache-Control': NO_STORE,
    'Content-Security-Policy': csp,
    Vary: 'Cookie',
    ...headers,
  });
  res.end(html);
}

/**
 * HTML fragments answer htmx requests: they are API responses, never rendered as documents, so
 * they get the shared API header policy (ADR-006) instead of the document set.
 * @param {import('node:http').ServerResponse} res @param {number} status @param {string} html
 */
function sendFragment(res, status, html) {
  useApiHeaders(res);
  res.writeHead(status, { 'Content-Type': 'text/html; charset=utf-8', 'Content-Length': Buffer.byteLength(html) });
  res.end(html);
}

/** Plain-text refusals (never rendered as HTML): the API header policy too. */
/** @param {import('node:http').ServerResponse} res @param {number} status @param {string} message */
export function sendText(res, status, message) {
  useApiHeaders(res);
  res.writeHead(status, { 'Content-Type': 'text/plain; charset=utf-8', 'Content-Length': Buffer.byteLength(message) });
  res.end(message);
}

/** @param {import('node:http').ServerResponse} res @param {string} location */
export function redirect(res, location) {
  res.writeHead(302, { Location: location, 'Cache-Control': 'no-store', 'Content-Length': 0 });
  res.end();
}

/** @param {import('node:http').IncomingMessage} req @returns {Promise<URLSearchParams | 'too-large' | null>} */
function readForm(req) {
  if (!(req.headers['content-type'] ?? '').startsWith('application/x-www-form-urlencoded')) {
    req.resume();
    return Promise.resolve(null);
  }
  if (Number(req.headers['content-length'] ?? 0) > MAX_BODY_BYTES) {
    req.resume();
    return Promise.resolve('too-large');
  }
  return new Promise((resolve, reject) => {
    let size = 0;
    let done = false;
    /** @type {Buffer[]} */
    const chunks = [];
    req.on('data', (chunk) => {
      if (done) return;
      size += chunk.length;
      if (size > MAX_BODY_BYTES) {
        done = true;
        resolve('too-large');
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (!done) resolve(new URLSearchParams(Buffer.concat(chunks).toString('utf8')));
    });
    req.on('error', reject);
  });
}

/** @param {{ csrfToken: string }} session @param {number} balanceCents @param {Partial<Parameters<typeof renderSecureTransferCard>[0]>} [extra] */
export const card = (session, balanceCents, extra = {}) =>
  renderSecureTransferCard({
    balanceText: formatCents(balanceCents),
    formAttributes: FORM_ATTRIBUTES,
    hiddenFields: { _csrf: session.csrfToken, idempotencyKey: newKey() },
    htmxButton: true,
    ...extra,
  });

const sleep = (/** @type {number} */ ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * The controls every fragment endpoint applies, in this order: POST only, rate
 * limit, same Origin, session, body size, CSRF. Answers the refusal itself and
 * returns null; otherwise returns the session and the parsed form.
 * @param {import('node:http').IncomingMessage} req @param {import('node:http').ServerResponse} res
 * @returns {Promise<{ session: NonNullable<ReturnType<typeof getSession>> & { user: object }, form: URLSearchParams } | null>}
 */
async function acceptFragmentPost(req, res) {
  if (req.method !== 'POST') {
    req.resume();
    res.setHeader('Allow', 'POST');
    sendText(res, 405, 'Method Not Allowed');
    return null;
  }
  const session = getSession(req.headers.cookie);
  const bucket = takeToken(req, session);
  if (!bucket.ok) {
    req.resume();
    res.setHeader('Retry-After', String(Math.ceil(bucket.retryAfterMs / 1000)));
    sendText(res, 429, 'Demasiadas solicitudes.');
    return null;
  }
  if (!isSameOrigin(req)) {
    req.resume();
    sendText(res, 403, 'Forbidden: cross-origin request');
    return null;
  }
  if (!session?.user) {
    req.resume();
    sendText(res, 401, 'Sesión no válida.');
    return null;
  }
  const form = await readForm(req);
  if (form === 'too-large') {
    res.setHeader('Connection', 'close');
    sendText(res, 413, 'Solicitud demasiado grande.');
    return null;
  }
  if (!form || !csrfMatches(session, form.get('_csrf'))) {
    sendText(res, 403, 'Forbidden: missing or invalid CSRF token');
    return null;
  }
  return { session: /** @type {any} */ (session), form };
}

/**
 * POST /htmx/devices/select and /htmx/devices/restart (after acceptFragmentPost).
 * No simulated latency: the Luxel device view has none either.
 * @param {import('node:http').ServerResponse} res @param {{ user: { id: string } }} session @param {URLSearchParams} form @param {'select' | 'restart'} kind
 */
async function deviceCommand(res, session, form, kind) {
  const store = await getDeviceStore();
  if (!store) {
    sendText(res, 503, 'Almacenamiento no configurado (DATABASE_URL).');
    return;
  }
  // Every answered request hands out the key for the next one (a network failure
  // leaves the old key in the page, so the retry of the same intent is idempotent).
  const refuse = (/** @type {number} */ status, /** @type {string} */ message) =>
    sendFragment(res, status, renderErrorFragment({ message, idempotencyKey: newKey() }));
  /** @type {import('../../shared/server/devices.mjs').PanelCommand} */
  let command = { kind: 'restart' };
  if (kind === 'select') {
    const deviceId = form.get('deviceId') ?? '';
    if (!DEVICE_ID.test(deviceId)) return refuse(400, 'Dispositivo no válido.');
    command = { kind: 'select', deviceId };
  }
  const idempotencyKey = form.get('idempotencyKey') ?? '';
  if (!IDEMPOTENCY_KEY.test(idempotencyKey)) return refuse(400, 'Falta una clave de idempotencia válida.');

  // No expectedVersion: like /htmx/transfer, duplicates are stopped by the idempotency key.
  const outcome = await store.apply(session.user.id, { command, idempotencyKey });
  switch (outcome.status) {
    case 'ok':
      sendFragment(
        res,
        200,
        renderCommandFragment({ panel: outcome.panel, changed: outcome.changed, kind, actionId: outcome.actionId, idempotencyKey: newKey() }),
      );
      return;
    case 'invalid':
      return refuse(400, outcome.message);
    case 'idempotency_mismatch':
      return refuse(409, 'La clave de idempotencia ya se usó con otra solicitud.');
    default:
      return refuse(409, 'Conflicto de estado.');
  }
}

/**
 * @param {import('node:http').IncomingMessage} req @param {import('node:http').ServerResponse} res @param {PageStyles} [styles]
 * @param {{ early?: boolean }} [options] early: the Sprint 8 pages write their head before reading (05-htmx-css)
 */
export async function handle(req, res, styles = LINKED_STYLES, options = {}) {
  if (await ledgerRoutes.handle(req, res, styles, options)) return true;
  const path = (req.url ?? '/').split('?')[0];
  const method = req.method ?? 'GET';

  if (path === '/' && method === 'GET') {
    redirect(res, getSession(req.headers.cookie)?.user ? '/secure-transfer' : '/login');
    return true;
  }

  if (path === '/login' && method === 'GET') {
    let session = getSession(req.headers.cookie);
    if (session?.user) {
      redirect(res, '/secure-transfer');
      return true;
    }
    /** @type {Record<string, string>} */
    const headers = {};
    if (!session) {
      session = createAnonymousSession();
      headers['Set-Cookie'] = sessionCookie(session);
    }
    const flash = session.flash;
    session.flash = null;
    const body = renderLoginBody({ csrfToken: session.csrfToken, error: flash?.error ?? null, username: flash?.username ?? '' });
    const { stylesheet, head, csp } = styles.login;
    sendHtml(res, 200, renderDocument({ title: 'Iniciar sesión · Baseline 5 (HTMX)', variant: VARIANT, body, head, stylesheet }), headers, csp);
    return true;
  }

  if (path === '/secure-transfer' && method === 'GET') {
    const session = getSession(req.headers.cookie);
    if (!session?.user) {
      redirect(res, '/login');
      return true;
    }
    const service = await getTransferService();
    if (!service) {
      sendText(res, 503, 'Almacenamiento no configurado (DATABASE_URL).');
      return true;
    }
    const { balanceCents } = await service.getCheckingAccount(session.user.id);
    const body = `<main class="scenario-a">${card(session, balanceCents)}</main>`;
    const { stylesheet, head, csp } = styles['secure-transfer'];
    sendHtml(res, 200, renderDocument({ title: 'Transferencia Segura · Baseline 5 (HTMX)', variant: VARIANT, body, head, scripts: SCRIPTS, stylesheet }), {}, csp);
    return true;
  }

  if (path === '/device-panel' && method === 'GET') {
    const session = getSession(req.headers.cookie);
    if (!session?.user) {
      redirect(res, '/login');
      return true;
    }
    const store = await getDeviceStore();
    if (!store) {
      sendText(res, 503, 'Almacenamiento no configurado (DATABASE_URL).');
      return true;
    }
    const panel = await store.getPanel(session.user.id);
    const body = renderDevicePanel({ panel, csrfToken: session.csrfToken, idempotencyKey: newKey() });
    const { stylesheet, head, csp } = styles['device-panel'];
    sendHtml(res, 200, renderDocument({ title: 'Panel de dispositivos · Baseline 5 (HTMX)', variant: VARIANT, body, head, scripts: SCRIPTS, stylesheet }), {}, csp);
    return true;
  }

  if (path === SELECT_PATH || path === RESTART_PATH) {
    const accepted = await acceptFragmentPost(req, res);
    if (accepted) await deviceCommand(res, accepted.session, accepted.form, path === SELECT_PATH ? 'select' : 'restart');
    return true;
  }

  if (path === '/htmx/transfer') {
    const accepted = await acceptFragmentPost(req, res);
    if (!accepted) return true;
    const { session, form } = accepted;
    const service = await getTransferService();
    if (!service) {
      sendText(res, 503, 'Almacenamiento no configurado (DATABASE_URL).');
      return true;
    }
    const recipient = form.get('recipient') ?? '';
    const amount = form.get('amount') ?? '';
    const amountCents = parseAmountToCents(amount);
    const current = await service.getCheckingAccount(session.user.id);
    const errorCard = (/** @type {number} */ status, /** @type {string} */ message, balanceCents = current.balanceCents) => {
      sendFragment(res, status, card(session, balanceCents, { recipient, amount, notice: { kind: 'error', message } }));
      return true;
    };
    if (amountCents === null) return errorCard(400, 'Ingresa un monto válido con hasta dos decimales.');

    await sleep(TRANSFER_DELAY_MS);
    const outcome = await service.transfer(session.user.id, { recipient, amountCents, idempotencyKey: form.get('idempotencyKey') });
    switch (outcome.status) {
      case 'ok':
        sendFragment(
          res,
          200,
          card(session, outcome.balanceCents, {
            notice: {
              kind: 'success',
              amountText: formatCents(outcome.amountCents),
              recipient: outcome.recipient,
              balanceText: formatCents(outcome.balanceCents),
              transactionId: outcome.transactionId,
            },
          }),
        );
        return true;
      case 'invalid':
        return errorCard(400, outcome.message);
      case 'insufficient_funds':
        return errorCard(422, `El monto supera tu saldo disponible (${formatCents(outcome.balanceCents)}).`, outcome.balanceCents);
      case 'idempotency_mismatch':
        return errorCard(409, 'La clave de idempotencia ya se usó con otra solicitud.');
      default:
        return errorCard(409, 'Conflicto de estado.');
    }
  }

  return false;
}
