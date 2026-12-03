// A public view with no store: enough to serve a filled page in the CLI tests.
import { randomBytes } from 'node:crypto';

const sessions = new Map();
const cookieOf = (header) => /(?:^|;\s*)dev_session=([A-Za-z0-9_-]+)/.exec(header ?? '')?.[1];

export function resolveSession(cookie) {
  return sessions.get(cookieOf(cookie)) ?? null;
}

export function startSession() {
  const session = { id: randomBytes(16).toString('base64url'), userId: null, csrfToken: randomBytes(32).toString('base64url') };
  sessions.set(session.id, session);
  return { session, setCookie: `dev_session=${session.id}; Path=/; HttpOnly; SameSite=Strict` };
}

export const views = [
  {
    viewId: 'hello',
    public: true,
    async load() {
      return { stateVersion: 0, zones: { text: { text: 'Hola desde el servidor' } } };
    },
    async handleEvent(_session, event) {
      return { ok: true, fromVersion: event.stateVersion, stateVersion: event.stateVersion + 1, replayed: false, ops: [{ op: 'set', zoneId: 'text', state: { text: 'Saludo recibido' } }] };
    },
  },
];
