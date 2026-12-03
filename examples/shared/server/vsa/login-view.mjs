// VSA view adapter for the login view (public: it accepts the anonymous
// session the gateway starts for it). Same credentials check and session
// rotation as the baselines' POST /login (session.mjs), no rule of its own.
import { checkCredentials } from '../session.mjs';
import { rolesOf } from '../roles.mjs';

const LOGIN_DELAY_MS = Number(process.env.LOGIN_LATENCY_MS ?? 350);
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const MESSAGES = {
  missing: 'Ingresa usuario y contraseña.',
  bad: 'Usuario o contraseña incorrectos.',
};

/**
 * @param {{ next?: string, sessions: import('@luxel-framework/gateway').StoreSessions }} options
 *   sessions: the framework's SessionStore (Sprint 9: memory, PostgreSQL or delegated).
 */
export function createLoginViewAdapter({ next = 'secure-transfer', sessions }) {
  return {
    viewId: 'login',
    public: true,

    async load() {
      return { stateVersion: 0, zones: {} };
    },

    /**
     * @param {{ id: string }} session
     * @param {{ event: string, stateVersion: number, payload: Record<string, string | number | boolean> }} event
     */
    async handleEvent(session, event) {
      if (event.event !== 'session.login') return { ok: false, code: 'VALIDATION', message: 'Evento no soportado por la vista.', recovery: 'none' };
      const keys = Object.keys(event.payload).sort();
      const { username, password } = event.payload;
      if (keys.join() !== 'password,username' || typeof username !== 'string' || typeof password !== 'string') {
        return { ok: false, code: 'VALIDATION', message: 'Campos del evento inválidos.', recovery: 'none' };
      }
      if (username.trim() === '' || password === '') return { ok: false, code: 'VALIDATION', message: MESSAGES.missing, recovery: 'none' };
      await sleep(LOGIN_DELAY_MS);
      const user = checkCredentials(username, password);
      if (!user) return { ok: false, code: 'VALIDATION', message: MESSAGES.bad, recovery: 'none' };
      // Rotation: the anonymous session is dropped and a new id (and CSRF token) issued.
      const { setCookie } = await sessions.login(session.id, { userId: user.id, displayName: user.displayName, roles: rolesOf(user.id) });
      return {
        ok: true,
        fromVersion: event.stateVersion,
        stateVersion: event.stateVersion + 1,
        replayed: false,
        ops: [{ op: 'set', zoneId: 'error', state: { status: 'idle' } }],
        navigate: next,
        setCookies: [setCookie],
      };
    },
  };
}
