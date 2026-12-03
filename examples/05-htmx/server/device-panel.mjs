// App D-mini ("Panel de dispositivos", ADR-005) as HTML strings for 05-htmx.
//
// The page reproduces the DOM of the Luxel DOM version (render.dom@1 in
// examples/03-luxel/manifests/device-panel.json): the same elements, classes and
// texts (examples/shared/device-panel/text.mjs). The rules live in
// examples/shared/server/devices.mjs; nothing here decides anything.
//
// Fragment strategy ("HTMX with minimal responses", proposal v0.2.1): every
// request uses hx-swap="none" and the answer carries ONLY out-of-band pieces,
// each one replacing the inner content of an element that already exists:
//   - select:  the changed device buttons (previous and new selection), the
//              selected text and the cleared status region;
//   - restart: the restarted device button, the summary, the selected text and
//              the success notice;
//   - errors:  the error notice.
// Every answered request also carries a fresh idempotency key (one hidden input
// for the whole panel, replaced out of band). Inner swaps keep the buttons
// themselves in place, so focus and their htmx wiring survive.
// Every dynamic value goes through escapeHtml.

import { deviceText, selectedText, summaryText } from '../../shared/device-panel/text.mjs';
import { escapeHtml } from '../../shared/scenario-a/render.mjs';

/**
 * @typedef {import('../../shared/server/devices.mjs').Panel} Panel
 * @typedef {import('../../shared/server/devices.mjs').Device} Device
 */

export const SELECT_PATH = '/htmx/devices/select';
export const RESTART_PATH = '/htmx/devices/restart';

/** Replaces the inner content of the element with this id (htmx out-of-band swap). */
const oob = (/** @type {string} */ tag, /** @type {string} */ id, /** @type {string} */ inner) => `<${tag} id="${id}" hx-swap-oob="innerHTML">${inner}</${tag}>`;

/** @param {string} key */
const keyInput = (key, swap = false) =>
  `<input type="hidden" id="device-key" name="idempotencyKey" value="${escapeHtml(key)}"${swap ? ' hx-swap-oob="true"' : ''}>`;

/** @param {{ kind: 'success' | 'error', message: string } | null} notice */
const noticeHtml = (notice) => {
  if (!notice) return '';
  return notice.kind === 'error'
    ? `<p class="notice notice--error" role="alert" data-testid="error">${escapeHtml(notice.message)}</p>`
    : `<p class="notice notice--success" data-testid="confirmation">${escapeHtml(notice.message)}</p>`;
};

/** @param {Device} d @param {Panel} panel */
const deviceButton = (d, panel) =>
  `<button class="device" type="button" id="${d.deviceId}" data-key="${d.deviceId}" name="deviceId" value="${d.deviceId}" hx-post="${SELECT_PATH}">` +
  `${escapeHtml(deviceText(d, d.deviceId === panel.selected))}</button>`;

/**
 * The panel (main), rendered once per page load.
 * The section holds the htmx attributes every button inherits:
 *   - hx-swap="none": the answer is out-of-band pieces only;
 *   - hx-include: the CSRF token and the current idempotency key;
 *   - hx-disabled-elt: every button of the panel is disabled while a request is in
 *     flight (the Luxel runtime disables every action zone while an event is busy).
 * `main` also carries the class "form" so the restart button can point its
 * indicator at it: styles.css shows the busy label (".form.htmx-request
 * .button__busy") under it, as on the transfer page. devices.css loads after
 * styles.css, so `.devices { display: grid }` keeps the layout of the Luxel page.
 * @param {{ panel: Panel, csrfToken: string, idempotencyKey: string }} options
 */
export function renderDevicePanel({ panel, csrfToken, idempotencyKey }) {
  return (
    '<main class="devices form">' +
    '<section class="card devices__card" data-testid="device-panel" hx-swap="none" hx-include="#device-csrf,#device-key" hx-disabled-elt=".devices__card button">' +
    '<h1>Panel de dispositivos</h1>' +
    `<p class="devices__summary" id="device-summary">${escapeHtml(summaryText(panel))}</p>` +
    `<div class="devices__grid">${panel.devices.map((d) => deviceButton(d, panel)).join('')}</div>` +
    `<p class="devices__selected" id="device-selected">${escapeHtml(selectedText(panel))}</p>` +
    `<button class="button" type="button" data-action="restart" hx-post="${RESTART_PATH}" hx-indicator="closest main" aria-busy="false">` +
    '<span class="button__idle">Reiniciar dispositivo</span>' +
    '<span class="button__busy"><span class="spinner" aria-hidden="true"></span>Reiniciando…</span></button>' +
    '<div aria-live="polite" id="device-result"></div>' +
    `<input type="hidden" id="device-csrf" name="_csrf" value="${escapeHtml(csrfToken)}">${keyInput(idempotencyKey)}` +
    '</section></main>'
  );
}

/**
 * The answer to an accepted command: only what changed, plus the next key.
 * @param {{ panel: Panel, changed: string[], kind: 'select' | 'restart', actionId?: string, idempotencyKey: string }} options
 */
export function renderCommandFragment({ panel, changed, kind, actionId, idempotencyKey }) {
  let html = '';
  for (const id of changed) {
    const d = panel.devices.find((x) => x.deviceId === id);
    if (d) html += oob('button', d.deviceId, escapeHtml(deviceText(d, d.deviceId === panel.selected)));
  }
  if (kind === 'restart') html += oob('p', 'device-summary', escapeHtml(summaryText(panel)));
  html += oob('p', 'device-selected', escapeHtml(selectedText(panel)));
  let notice = null;
  if (kind === 'restart') {
    const d = panel.devices.find((x) => x.deviceId === panel.selected);
    // Same text as examples/shared/server/vsa/device-panel-view.mjs.
    notice = { kind: /** @type {const} */ ('success'), message: `${d?.name} reiniciado: en línea, sin alertas. Referencia ${actionId}` };
  }
  html += oob('div', 'device-result', noticeHtml(notice));
  return html + keyInput(idempotencyKey, true);
}

/**
 * The answer to a refused command (validation, the rule, idempotency): the error notice and the next key.
 * @param {{ message: string, idempotencyKey: string }} options
 */
export function renderErrorFragment({ message, idempotencyKey }) {
  return oob('div', 'device-result', noticeHtml({ kind: 'error', message })) + keyInput(idempotencyKey, true);
}
