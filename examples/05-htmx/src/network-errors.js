// HTMX shows nothing when a request never gets an answer. Scenario A and the
// device panel must tell the user, like every other implementation, so this
// listener renders the same error notice (textContent only) in the card's live
// region. The hidden idempotencyKey is left as it was, so retrying the same
// intent cannot charge (or restart) twice.
document.addEventListener('htmx:sendError', (event) => {
  const card = event.target.closest('[data-testid="secure-transfer"], [data-testid="device-panel"]');
  const live = card?.querySelector('[aria-live]');
  if (!live) return;
  const notice = document.createElement('p');
  notice.className = 'notice notice--error';
  notice.setAttribute('role', 'alert');
  notice.setAttribute('data-testid', 'error');
  notice.textContent = 'No se pudo contactar al servidor. Revisa tu conexión e inténtalo de nuevo.';
  live.replaceChildren(notice);
});
