// Baseline 4: vanilla JavaScript for Scenario A and the login page. Talks to
// the shared JSON API exactly like the SPA: session in the HttpOnly cookie,
// CSRF token in memory, Idempotency-Key per intent. DOM is built with
// textContent / createElement only (never innerHTML).

const $ = (selector) => document.querySelector(selector);

async function session() {
  const response = await fetch('/api/session', { credentials: 'same-origin' });
  return response.json();
}

const grouped = new Intl.NumberFormat('en-US', { maximumFractionDigits: 0 });
function formatCents(cents) {
  const abs = Math.abs(cents);
  const text = `$${grouped.format(Math.trunc(abs / 100))}.${String(abs % 100).padStart(2, '0')}`;
  return cents < 0 ? `-${text}` : text;
}

/** "250", "250.5", "250,50" → integer cents (string arithmetic; money is never a float). */
function parseAmount(input) {
  const match = /^(\d{1,9})(?:[.,](\d{1,2}))?$/.exec(input.trim());
  if (!match) return null;
  return Number(match[1]) * 100 + Number((match[2] ?? '').padEnd(2, '0'));
}

function el(tag, attributes = {}, ...children) {
  const node = document.createElement(tag);
  for (const [name, value] of Object.entries(attributes)) node.setAttribute(name, value);
  for (const child of children) node.append(child);
  return node;
}

function setBusy(form, busy) {
  const button = form.querySelector('button[type="submit"]');
  for (const input of form.querySelectorAll('input:not([type="hidden"])')) input.disabled = busy;
  button.disabled = busy;
  button.setAttribute('aria-busy', String(busy));
  button.replaceChildren(...(busy ? [el('span', { class: 'spinner', 'aria-hidden': 'true' }), 'Autorizando…'] : ['Autorizar Pago']));
}

function showNotice(live, notice) {
  if (!notice) return live.replaceChildren();
  if (notice.kind === 'error') {
    return live.replaceChildren(el('p', { class: 'notice notice--error', role: 'alert', 'data-testid': 'error' }, notice.message));
  }
  return live.replaceChildren(
    el(
      'p',
      { class: 'notice notice--success', 'data-testid': 'confirmation' },
      'Pago de ',
      el('strong', {}, notice.amountText),
      ' a ',
      el('strong', {}, notice.recipient),
      ' autorizado. Nuevo saldo: ',
      el('strong', {}, notice.balanceText),
      '.',
      el('span', { class: 'notice__meta' }, `Referencia ${notice.transactionId}`),
    ),
  );
}

async function errorMessage(response) {
  try {
    const body = await response.json();
    if (typeof body?.error === 'string') return body.error;
  } catch {
    // not JSON
  }
  return `La operación fue rechazada (HTTP ${response.status}).`;
}

/* ---------------------------------------------------------------- login */

async function initLogin(form) {
  const info = await session();
  form.querySelector('input[name="_csrf"]').value = info.csrfToken;
  form.addEventListener('submit', () => {
    const button = form.querySelector('button[type="submit"]');
    button.setAttribute('aria-busy', 'true');
    button.replaceChildren(el('span', { class: 'spinner', 'aria-hidden': 'true' }), 'Verificando…');
    for (const input of form.querySelectorAll('input')) input.readOnly = true;
    setTimeout(() => {
      button.disabled = true;
    });
  });
}

/* ------------------------------------------------------- Scenario A */

async function initTransfer(card) {
  const form = card.querySelector('form');
  const live = card.querySelector('[aria-live]');
  const balance = card.querySelector('[data-testid="balance"]');
  const [info, accounts] = await Promise.all([
    session(),
    fetch('/api/accounts', { credentials: 'same-origin' }).then((r) => (r.ok ? r.json() : null)),
  ]);
  if (!info.authenticated || !accounts) {
    location.assign('/login');
    return;
  }
  let balanceCents = accounts.accounts.find((a) => a.id === 'checking')?.balanceCents ?? 0;
  balance.textContent = formatCents(balanceCents);
  // One key per user intent: kept across a network failure, replaced after any answer.
  let pendingKey = null;

  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (form.querySelector('button').disabled) return;
    const recipient = form.recipient.value.trim();
    const amountCents = parseAmount(form.amount.value);
    let error = null;
    if (recipient === '') error = 'Indica el destinatario.';
    else if (recipient.length > 80) error = 'El destinatario no es válido.';
    else if (amountCents === null) error = 'Ingresa un monto válido con hasta dos decimales.';
    else if (amountCents <= 0) error = 'El monto debe ser mayor que cero.';
    else if (amountCents > balanceCents) error = `El monto supera tu saldo disponible (${formatCents(balanceCents)}).`;
    if (error) {
      showNotice(live, { kind: 'error', message: error });
      return;
    }

    pendingKey ??= crypto.randomUUID().replaceAll('-', '');
    setBusy(form, true);
    try {
      let response;
      try {
        response = await fetch('/api/transfer', {
          method: 'POST',
          credentials: 'same-origin',
          headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': info.csrfToken, 'Idempotency-Key': pendingKey },
          body: JSON.stringify({ recipient, amountCents }),
        });
      } catch {
        showNotice(live, { kind: 'error', message: 'No se pudo contactar al servidor. Revisa tu conexión e inténtalo de nuevo.' });
        return;
      }
      pendingKey = null;
      if (response.status === 401) {
        showNotice(live, { kind: 'error', message: 'Tu sesión expiró. Vuelve a iniciar sesión.' });
        return;
      }
      if (!response.ok) {
        showNotice(live, { kind: 'error', message: await errorMessage(response) });
        return;
      }
      const result = await response.json();
      balanceCents = result.newBalanceCents;
      balance.textContent = formatCents(balanceCents);
      form.reset();
      showNotice(live, {
        kind: 'success',
        amountText: formatCents(result.amountCents),
        recipient,
        balanceText: formatCents(result.newBalanceCents),
        transactionId: result.transactionId,
      });
    } finally {
      setBusy(form, false);
    }
  });
}

const loginForm = $('form[action="/login"]');
const transferCard = $('[data-testid="secure-transfer"]');
if (loginForm) initLogin(loginForm);
if (transferCard) initTransfer(transferCard);
