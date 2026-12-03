// Auth and data endpoints, shared by every example (same code, same latency):
//
//   GET  /api/session        anonymous or authenticated session info + CSRF token
//   POST /api/login          JSON login (SPA)              ─┐
//   POST /api/logout         JSON logout (SPA)              │ Origin + CSRF + JSON
//   POST /api/transfer       JSON transfer + Idempotency-Key ─┘
//   GET  /api/dashboard | /api/transactions | /api/accounts   401 without a session
//   GET  /api/ledger/dashboard      Scenario B (ledger.mjs): ETag + private, no-cache, 304 ─┐ 401 without
//   GET  /api/ledger/transactions   Scenario C: ?q=&category=&sort=&page=, no-store       ─┘ a session
//   POST /login, POST /logout  HTML form flow (works without JavaScript)
//
// Every state-changing request needs a same-origin Origin header and the
// session's CSRF token. Every response that carries user data is
// `Cache-Control: private, no-store`, except GET /api/ledger/dashboard (see sendLedgerDashboard). Bodies over MAX_BODY_BYTES get 413.
//
// Money moves only through business.mjs (PostgreSQL, ADR-002); the checking
// balance shown anywhere is read from the same store.

import { useApiHeaders } from './api-headers.mjs';
import { getTransferService } from './business.mjs';
import { takeToken } from './rate-limit.mjs';
import { getAccounts, getDashboardData, getTransactions } from './data.mjs';
import { getLedgerPool, ledgerOps, normalizeQuery } from './ledger.mjs';
import {
  authenticate,
  clearedSessionCookie,
  createAnonymousSession,
  csrfMatches,
  destroySession,
  getSession,
  sessionCookie,
} from './session.mjs';

const MAX_BODY_BYTES = 10_000;
const LOGIN_DELAY_MS = Number(process.env.LOGIN_LATENCY_MS ?? 350);
const TRANSFER_DELAY_MS = Number(process.env.TRANSFER_LATENCY_MS ?? 400);
const LOOPBACK = new Set(['localhost', '127.0.0.1', '[::1]']);

const MESSAGES = {
  missingCredentials: 'Ingresa usuario y contraseña.',
  badCredentials: 'Usuario o contraseña incorrectos.',
};

/** @typedef {import('node:http').IncomingMessage} Req */
/** @typedef {import('node:http').ServerResponse} Res */
/** @typedef {import('./session.d.mts').Session} Session */

const sleep = (/** @type {number} */ ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * @param {Res} res @param {number} status @param {unknown} body
 * @param {Record<string, string | string[]>} [headers]
 */
function sendJson(res, status, body, headers = {}) {
  const payload = JSON.stringify(body);
  useApiHeaders(res);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(payload),
    ...headers,
  });
  res.end(payload);
}

/** @param {Res} res @param {number} status @param {Record<string, string | string[]>} [headers] */
function sendEmpty(res, status, headers = {}) {
  useApiHeaders(res);
  res.writeHead(status, { 'Content-Length': 0, ...headers });
  res.end();
}

/** @param {Res} res @param {string} location @param {string[]} [cookies] */
function seeOther(res, location, cookies = []) {
  sendEmpty(res, 303, cookies.length ? { Location: location, 'Set-Cookie': cookies } : { Location: location });
}

/** @param {Res} res @param {string} message */
function forbidden(res, message) {
  const body = `Forbidden: ${message}`;
  useApiHeaders(res);
  res.writeHead(403, {
    'Content-Type': 'text/plain; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
  });
  res.end(body);
}

/**
 * The Origin header must name this host. https always; http only on loopback
 * (local runs). Behind Cloudflare + Envoy the Host header is the public name.
 * @param {Req} req
 */
export function isSameOrigin(req) {
  const origin = req.headers.origin;
  const host = req.headers.host;
  if (!origin || !host) return false;
  let url;
  try {
    url = new URL(origin);
  } catch {
    return false;
  }
  if (url.host !== host) return false;
  return url.protocol === 'https:' || (url.protocol === 'http:' && LOOPBACK.has(url.hostname));
}

class PayloadTooLarge extends Error {}

/** @param {Req} req @returns {Promise<string>} */
function readBody(req) {
  return new Promise((resolve, reject) => {
    if (Number(req.headers['content-length'] ?? 0) > MAX_BODY_BYTES) {
      reject(new PayloadTooLarge());
      req.resume(); // drain, so the 413 can be written
      return;
    }
    let size = 0;
    let rejected = false;
    /** @type {Buffer[]} */
    const chunks = [];
    req.on('data', (/** @type {Buffer} */ chunk) => {
      if (rejected) return;
      size += chunk.length;
      if (size > MAX_BODY_BYTES) {
        rejected = true;
        reject(new PayloadTooLarge());
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (!rejected) resolve(Buffer.concat(chunks).toString('utf8'));
    });
    req.on('error', reject);
  });
}

/** JSON object body, or null when it is not one. PayloadTooLarge propagates (→ 413). */
/** @param {Req} req @returns {Promise<Record<string, unknown> | null>} */
async function readJson(req) {
  if (!(req.headers['content-type'] ?? '').startsWith('application/json')) {
    req.resume();
    return null;
  }
  const raw = await readBody(req);
  try {
    const parsed = JSON.parse(raw);
    return typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

/** @param {Req} req @returns {Promise<URLSearchParams | null>} */
async function readForm(req) {
  if (!(req.headers['content-type'] ?? '').startsWith('application/x-www-form-urlencoded')) {
    req.resume();
    return null;
  }
  return new URLSearchParams(await readBody(req));
}

/**
 * GET /api/ledger/dashboard (Scenario B, SPEC.md). The one documented exception to the API's
 * `no-store` (ADR-006): the dashboard is polled every 5 s, and `ETag: "<version>"` with
 * `Cache-Control: private, no-cache` lets the browser's own HTTP cache keep the last answer (never
 * a shared cache: private) and revalidate it with If-None-Match on every poll (no-cache), so an
 * unchanged dashboard costs a 304 with no body. The version is the dashboard's, from the same
 * single statement that reads it. Vary: Cookie because the answer depends on the session. The
 * rest of the API header policy (nosniff, CORP same-origin) stays.
 * @param {Req} req @param {Res} res @param {string} userId
 */
export async function sendLedgerDashboard(req, res, userId) {
  const pool = await getLedgerPool();
  if (!pool) return sendJson(res, 503, { error: 'Almacenamiento no configurado (DATABASE_URL).' });
  const dashboard = await ledgerOps.dashboard(pool, userId);
  const etag = `"${dashboard.version}"`;
  const cache = { ETag: etag, 'Cache-Control': 'private, no-cache', Vary: 'Cookie' };
  if (req.headers['if-none-match'] === etag) {
    useApiHeaders(res);
    res.writeHead(304, cache);
    res.end();
    return;
  }
  return sendJson(res, 200, dashboard, cache);
}

/** @param {Session} session */
const sessionInfo = (session) => ({
  authenticated: session.user !== null,
  user: session.user,
  csrfToken: session.csrfToken,
});

/* ------------------------------------------------------------------ */
/* JSON API                                                            */
/* ------------------------------------------------------------------ */

/** @param {Req} req @param {Res} res @param {string} path */
async function handleApi(req, res, path) {
  const method = req.method ?? 'GET';
  const session = getSession(req.headers.cookie);

  if (path === '/api/session') {
    if (method !== 'GET') return sendJson(res, 405, { error: 'Método no permitido.' }, { Allow: 'GET' });
    if (session) return sendJson(res, 200, sessionInfo(session));
    const fresh = createAnonymousSession();
    return sendJson(res, 200, sessionInfo(fresh), { 'Set-Cookie': sessionCookie(fresh) });
  }

  if (path === '/api/ledger/dashboard' || path === '/api/ledger/transactions') {
    if (method !== 'GET') return sendJson(res, 405, { error: 'Método no permitido.' }, { Allow: 'GET' });
    if (!session?.user) return sendJson(res, 401, { error: 'Sesión no válida.' });
    if (path === '/api/ledger/dashboard') return sendLedgerDashboard(req, res, session.user.id);
    const pool = await getLedgerPool();
    if (!pool) return sendJson(res, 503, { error: 'Almacenamiento no configurado (DATABASE_URL).' });
    const params = new URL(req.url ?? '/', 'http://localhost').searchParams;
    const query = normalizeQuery({ q: params.get('q') ?? '', category: params.get('category') ?? '', sort: params.get('sort') ?? '', page: params.get('page') ?? '' });
    return sendJson(res, 200, await ledgerOps.transactions(pool, session.user.id, query));
  }

  if (path === '/api/transactions') {
    if (method !== 'GET') return sendJson(res, 405, { error: 'Método no permitido.' }, { Allow: 'GET' });
    if (!session?.user) return sendJson(res, 401, { error: 'Sesión no válida.' });
    return sendJson(res, 200, getTransactions());
  }
  if (path === '/api/dashboard' || path === '/api/accounts') {
    if (method !== 'GET') return sendJson(res, 405, { error: 'Método no permitido.' }, { Allow: 'GET' });
    if (!session?.user) return sendJson(res, 401, { error: 'Sesión no válida.' });
    const service = await getTransferService();
    if (!service) return sendJson(res, 503, { error: 'Almacenamiento no configurado (DATABASE_URL).' });
    const { balanceCents } = await service.getCheckingAccount(session.user.id);
    return sendJson(res, 200, path === '/api/dashboard' ? getDashboardData(balanceCents) : { accounts: getAccounts(balanceCents) });
  }

  if (path !== '/api/login' && path !== '/api/logout' && path !== '/api/transfer') {
    return sendJson(res, 404, { error: 'No encontrado.' });
  }
  if (method !== 'POST') return sendJson(res, 405, { error: 'Método no permitido.' }, { Allow: 'POST' });
  if (path === '/api/transfer') {
    const bucket = takeToken(req, session);
    if (!bucket.ok) {
      req.resume();
      return sendJson(res, 429, { error: 'Demasiadas solicitudes.' }, { 'Retry-After': String(Math.ceil(bucket.retryAfterMs / 1000)) });
    }
  }
  if (!isSameOrigin(req)) return sendJson(res, 403, { error: 'Origen no permitido.' });
  if (!session) return sendJson(res, 401, { error: 'Sesión no válida.' });
  if (!csrfMatches(session, req.headers['x-csrf-token'])) {
    return sendJson(res, 403, { error: 'Token CSRF ausente o inválido.' });
  }

  if (path === '/api/logout') {
    destroySession(session);
    return sendEmpty(res, 204, { 'Set-Cookie': clearedSessionCookie() });
  }

  let body;
  try {
    body = await readJson(req);
  } catch (error) {
    if (error instanceof PayloadTooLarge) return sendJson(res, 413, { error: 'Solicitud demasiado grande.' }, { Connection: 'close' });
    throw error;
  }
  if (!body) return sendJson(res, 400, { error: 'Cuerpo de la solicitud inválido.' });

  if (path === '/api/login') {
    const { username, password } = body;
    if (typeof username !== 'string' || typeof password !== 'string' || username.trim() === '' || password === '') {
      return sendJson(res, 400, { error: MESSAGES.missingCredentials });
    }
    await sleep(LOGIN_DELAY_MS);
    const next = authenticate(session, username, password);
    if (!next) return sendJson(res, 401, { error: MESSAGES.badCredentials });
    return sendJson(res, 200, sessionInfo(next), { 'Set-Cookie': sessionCookie(next) });
  }

  // POST /api/transfer — rules and atomicity live in business.mjs.
  if (!session.user) return sendJson(res, 401, { error: 'Sesión no válida.' });
  const service = await getTransferService();
  if (!service) return sendJson(res, 503, { error: 'Almacenamiento no configurado (DATABASE_URL).' });
  await sleep(TRANSFER_DELAY_MS);
  const outcome = await service.transfer(session.user.id, {
    recipient: body.recipient,
    amountCents: body.amountCents,
    idempotencyKey: req.headers['idempotency-key'],
  });
  return sendTransferOutcome(res, outcome);
}

/**
 * Maps a business outcome to the JSON API. Same mapping for every baseline.
 * @param {Res} res
 * @param {Awaited<ReturnType<NonNullable<Awaited<ReturnType<typeof getTransferService>>>['transfer']>>} outcome
 */
export function sendTransferOutcome(res, outcome) {
  switch (outcome.status) {
    case 'ok':
      return sendJson(res, 200, {
        transactionId: outcome.transactionId,
        amountCents: outcome.amountCents,
        newBalanceCents: outcome.balanceCents,
        replayed: outcome.replayed === true,
      });
    case 'invalid':
      return sendJson(res, 400, { error: outcome.message, field: outcome.field });
    case 'insufficient_funds':
      return sendJson(res, 422, { error: 'El monto supera tu saldo disponible.' });
    case 'idempotency_mismatch':
      return sendJson(res, 409, { error: 'La clave de idempotencia ya se usó con otra solicitud.' });
    default:
      return sendJson(res, 409, { error: 'Conflicto de estado.' });
  }
}

/* ------------------------------------------------------------------ */
/* HTML form flow (no JavaScript needed)                               */
/* ------------------------------------------------------------------ */

/** @param {Req} req @param {Res} res @param {'/login' | '/logout'} path */
async function handleForm(req, res, path) {
  if (!isSameOrigin(req)) return forbidden(res, 'cross-origin request');
  const session = getSession(req.headers.cookie);
  let form;
  try {
    form = await readForm(req);
  } catch (error) {
    if (error instanceof PayloadTooLarge) return forbidden(res, 'request too large');
    throw error;
  }
  if (!session || !form || !csrfMatches(session, form.get('_csrf'))) {
    return forbidden(res, 'missing or invalid CSRF token');
  }

  if (path === '/logout') {
    destroySession(session);
    return seeOther(res, '/login', [clearedSessionCookie()]);
  }

  const username = form.get('username') ?? '';
  const password = form.get('password') ?? '';
  if (username.trim() === '' || password === '') {
    session.flash = { error: MESSAGES.missingCredentials, username };
    return seeOther(res, '/login');
  }
  await sleep(LOGIN_DELAY_MS);
  const next = authenticate(session, username, password);
  if (!next) {
    session.flash = { error: MESSAGES.badCredentials, username };
    return seeOther(res, '/login');
  }
  return seeOther(res, '/', [sessionCookie(next)]);
}

/**
 * Handles /api/* and the POST /login, /logout forms.
 * @param {Req} req @param {Res} res
 * @returns {boolean} true when the request belongs here (the response is sent asynchronously).
 */
export function handleAppRequest(req, res) {
  const path = (req.url ?? '/').split('?')[0] ?? '/';
  const isForm = req.method === 'POST' && (path === '/login' || path === '/logout');
  if (!isForm && !path.startsWith('/api/')) return false;

  const work = isForm ? handleForm(req, res, /** @type {'/login' | '/logout'} */ (path)) : handleApi(req, res, path);
  work.catch((error) => {
    console.error('api:', error);
    if (!res.headersSent) sendJson(res, 500, { error: 'Error interno.' });
    else res.end();
  });
  return true;
}
