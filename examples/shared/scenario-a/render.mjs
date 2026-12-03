// Scenario A ("Transferencia Segura") as plain HTML strings, for the baselines
// without React: 04-vanilla renders it at build time, 05-htmx per request.
// The DOM matches what SecureTransferView.tsx renders (same elements,
// attributes and classes), so all implementations look and behave alike.
// Every dynamic value goes through escapeHtml.

/** @param {unknown} value */
export function escapeHtml(value) {
  return String(value)
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

/**
 * @typedef {{ kind: 'error', message: string }
 *   | { kind: 'success', amountText: string, recipient: string, balanceText: string, transactionId: string }} Notice
 */

/** @param {Notice | null | undefined} notice */
export function renderNotice(notice) {
  if (!notice) return '<div aria-live="polite"></div>';
  if (notice.kind === 'error') {
    return `<div aria-live="polite"><p class="notice notice--error" role="alert" data-testid="error">${escapeHtml(notice.message)}</p></div>`;
  }
  return (
    '<div aria-live="polite"><p class="notice notice--success" data-testid="confirmation">' +
    `Pago de <strong>${escapeHtml(notice.amountText)}</strong> a <strong>${escapeHtml(notice.recipient)}</strong> autorizado. ` +
    `Nuevo saldo: <strong>${escapeHtml(notice.balanceText)}</strong>.` +
    `<span class="notice__meta">Referencia ${escapeHtml(notice.transactionId)}</span></p></div>`
  );
}

/**
 * The card (section) — the unit HTMX swaps.
 * @param {{
 *   balanceText: string,
 *   formAttributes?: string,     // extra attributes on <form>, already safe (constant strings only)
 *   hiddenFields?: Record<string, string>,
 *   recipient?: string,
 *   amount?: string,
 *   notice?: Notice | null,
 *   htmxButton?: boolean,         // idle/busy labels toggled by CSS while HTMX is in flight
 * }} options
 */
export function renderSecureTransferCard({ balanceText, formAttributes = '', hiddenFields = {}, recipient = '', amount = '', notice = null, htmxButton = false }) {
  const hidden = Object.entries(hiddenFields)
    .map(([name, value]) => `<input type="hidden" name="${escapeHtml(name)}" value="${escapeHtml(value)}">`)
    .join('');
  const button = htmxButton
    ? '<button class="button" type="submit" aria-busy="false"><span class="button__idle">Autorizar Pago</span>' +
      '<span class="button__busy"><span class="spinner" aria-hidden="true"></span>Autorizando…</span></button>'
    : '<button class="button" type="submit" aria-busy="false">Autorizar Pago</button>';
  return (
    '<section class="card transfer" data-testid="secure-transfer" id="secure-transfer">' +
    '<header class="transfer__header"><h1>Transferencia Segura</h1>' +
    '<p class="balance"><span class="balance__label">Saldo disponible</span>' +
    `<output class="balance__value" data-testid="balance">${escapeHtml(balanceText)}</output></p></header>` +
    `<form class="form" novalidate method="post"${formAttributes ? ` ${formAttributes}` : ''}>${hidden}` +
    '<label for="recipient">Destinatario</label>' +
    `<input id="recipient" type="text" autocomplete="off" maxlength="80" name="recipient" value="${escapeHtml(recipient)}">` +
    '<label for="amount">Monto</label>' +
    `<input id="amount" type="text" inputmode="decimal" autocomplete="off" placeholder="0.00" name="amount" value="${escapeHtml(amount)}">` +
    `${button}</form>${renderNotice(notice)}</section>`
  );
}

/** The shared stylesheet, as every original baseline page loads it. */
export const SHARED_STYLESHEET = '<link rel="stylesheet" href="/static/styles.css">';

/**
 * A full document around a body.
 * `stylesheet` is the page's CSS in the head; only the Sprint 7 control variants (ADR-023) pass
 * one (their pruned CSS, inlined or linked); every original page keeps the shared stylesheet.
 * @param {{ title: string, variant: string, body: string, head?: string, scripts?: string, stylesheet?: string }} options
 */
export function renderDocument({ title, variant, body, head = '', scripts = '', stylesheet = SHARED_STYLESHEET }) {
  return renderDocumentHead({ title, variant, head, stylesheet }) + renderDocumentRest({ body, scripts });
}

/**
 * The start of renderDocument's output, up to and including `<body>`: what a page can send before
 * it has its data (Sprint 8 early flush in 05-htmx-css). renderDocumentHead(o) + renderDocumentRest(o)
 * is exactly renderDocument(o).
 * @param {{ title: string, variant: string, head?: string, stylesheet?: string }} options
 */
export function renderDocumentHead({ title, variant, head = '', stylesheet = SHARED_STYLESHEET }) {
  return (
    `<!doctype html><html lang="es" data-variant="${escapeHtml(variant)}"><head><meta charset="UTF-8">` +
    '<meta name="viewport" content="width=device-width, initial-scale=1.0">' +
    `<title>${escapeHtml(title)}</title>${stylesheet}${head}</head><body>`
  );
}

/** The rest of renderDocument's output, after `<body>`. @param {{ body: string, scripts?: string }} options */
export const renderDocumentRest = ({ body, scripts = '' }) => `${body}${scripts}</body></html>`;

/**
 * Login page with the same markup as LoginView.tsx (form posts to /login).
 * @param {{ csrfToken: string, error?: string | null, username?: string }} options
 */
export function renderLoginBody({ csrfToken, error = null, username = '' }) {
  return (
    '<div class="login"><section class="card login__card">' +
    '<a class="brand" href="/"><span class="brand__mark" aria-hidden="true"></span>Banca Demo</a>' +
    '<h1 class="login__title">Inicia sesión</h1><p class="login__subtitle">Accede a tus cuentas y autoriza pagos.</p>' +
    `<form class="form" method="post" action="/login" novalidate><input type="hidden" name="_csrf" value="${escapeHtml(csrfToken)}">` +
    '<label for="username">Usuario</label>' +
    `<input id="username" name="username" type="text" autocomplete="username" value="${escapeHtml(username)}">` +
    '<label for="password">Contraseña</label><input id="password" name="password" type="password" autocomplete="current-password" value="">' +
    '<button class="button" type="submit" aria-busy="false">Entrar</button></form>' +
    `<div aria-live="polite">${error ? `<p class="notice notice--error" role="alert" data-testid="login-error">${escapeHtml(error)}</p>` : ''}</div>` +
    '<p class="login__hint">Demo: <code>demo</code> / <code>luxel-demo</code><br>' +
    'La sesión vive en una cookie HttpOnly: ningún script de la página puede leerla.</p></section></div>'
  );
}

/** Dollar part grouped by Intl; cents by integer arithmetic (money is never a float). */
const grouped = new Intl.NumberFormat('en-US', { maximumFractionDigits: 0 });
/** "$1,500.00" / "-$84.21" from integer cents. Same output as format.ts. */
/** @param {number} cents */
export function formatCents(cents) {
  const abs = Math.abs(cents);
  const text = `$${grouped.format(Math.trunc(abs / 100))}.${String(abs % 100).padStart(2, '0')}`;
  return cents < 0 ? `-${text}` : text;
}
