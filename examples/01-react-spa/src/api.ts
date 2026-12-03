// The SPA's API client. The session id lives in an HttpOnly cookie the browser
// sends by itself (credentials: 'same-origin'); JavaScript never sees it. The
// CSRF token comes from GET /api/session and is kept in memory only.
import type { SessionInfo } from '@luxel-examples/app-template/types';

export class UnauthorizedError extends Error {
  constructor() {
    super('Tu sesión expiró. Vuelve a iniciar sesión.');
  }
}

async function errorMessage(response: Response): Promise<string> {
  try {
    const body: unknown = await response.json();
    if (typeof body === 'object' && body !== null && typeof (body as { error?: unknown }).error === 'string') {
      return (body as { error: string }).error;
    }
  } catch {
    // fall through
  }
  return `La operación fue rechazada (HTTP ${response.status}).`;
}

export async function getJson<T>(path: string): Promise<T> {
  const response = await fetch(path, { credentials: 'same-origin', headers: { Accept: 'application/json' } });
  if (response.status === 401) throw new UnauthorizedError();
  if (!response.ok) throw new Error(await errorMessage(response));
  return (await response.json()) as T;
}

async function post(path: string, csrfToken: string, body?: unknown): Promise<Response> {
  return fetch(path, {
    method: 'POST',
    credentials: 'same-origin',
    headers: {
      'X-CSRF-Token': csrfToken,
      ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
}

export const fetchSession = (): Promise<SessionInfo> => getJson<SessionInfo>('/api/session');

/** Resolves to the new session, or to an error message for the form. */
export async function login(
  csrfToken: string,
  username: string,
  password: string,
): Promise<SessionInfo | string> {
  let response: Response;
  try {
    response = await post('/api/login', csrfToken, { username, password });
  } catch {
    return 'No se pudo contactar al servidor. Revisa tu conexión e inténtalo de nuevo.';
  }
  if (!response.ok) return errorMessage(response);
  return (await response.json()) as SessionInfo;
}

export async function logout(csrfToken: string): Promise<void> {
  await post('/api/logout', csrfToken).catch(() => undefined);
}
