// Login to a Luxel host over HTTP (no browser, so a measured "cold" load starts with an empty
// cache). Speaks the protocol of the host it talks to: VSA 0.5 (JSON EventRequest, Sprint 5
// checkouts) or VSA 0.6 (the compact request, Sprint 6). Shared by phase0.mjs and the Sprint 6
// benches.
import { randomBytes } from 'node:crypto';

const cookiePair = (response) => (response.headers.getSetCookie()[0] ?? '').split(';')[0];

export async function loginLuxel(origin, { username = 'demo', password = 'luxel-demo' } = {}) {
  const first = await fetch(`${origin}/_luxel/view/login`);
  const anonymous = cookiePair(first);
  const csrf = first.headers.get('x-luxel-csrf');
  const state = await first.json();
  const eventId = randomBytes(16).toString('base64url');
  let body;
  if (state.vsa === '0.5.0') {
    body = JSON.stringify({
      vsa: state.vsa,
      type: 'EventRequest',
      viewId: 'login',
      eventId,
      event: 'session.login',
      stateVersion: state.stateVersion,
      viewToken: state.viewToken,
      payload: { username, password },
    });
  } else if (/^0\.[67]\./.test(state.vsa)) {
    // VSA 0.6/0.7 compact request: [vsa, viewId, eventIndex, eventId, stateVersion, viewToken, inputs].
    // The login view's only event is index 0; its inputs are username (0) and password (1).
    body = JSON.stringify([state.vsa, 'login', 0, eventId, state.stateVersion, state.viewToken, [username, password]]);
  } else {
    // VSA 0.8 (Sprint 9): the view token in a header (0.8.0 X-Luxel-View, 0.8.1 Avt); the body without it.
    body = JSON.stringify([state.vsa, 'login', 0, eventId, state.stateVersion, [username, password]]);
  }
  const response = await fetch(`${origin}/_luxel/event`, {
    method: 'POST',
    headers: { Origin: origin, Cookie: anonymous, 'X-CSRF-Token': csrf, 'Content-Type': 'application/json', ...(/^0\.[5-7]\./.test(state.vsa) ? {} : (state.vsa === '0.8.0' ? { 'X-Luxel-View': state.viewToken } : { Avt: state.viewToken })) },
    body,
  });
  if (response.status !== 200) throw new Error(`Luxel login ${origin}: HTTP ${response.status} ${await response.text()}`);
  return cookiePair(response) || anonymous;
}
