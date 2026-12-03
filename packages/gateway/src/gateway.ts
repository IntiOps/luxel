// The Luxel gateway (node:http). Two routes, nothing else:
//
//   GET  /_luxel/view/<viewId>   DynamicState for the session (Cache-Control: no-store)
//   POST /_luxel/event           the single endpoint for business events (decision 11), on the
//                                compact VSA 0.6 wire (ADR-016): the request addresses the event
//                                and its inputs by index in the view's manifest; the answer
//                                addresses zones by slot index (compiled views) or by path
//                                (views generated at run time) and sends messages as templates.
//
// The gateway knows no business rule. Sessions come from a SessionResolver
// (the examples' login, same cookie) and each view's state and events from a
// ViewAdapter; the adapter calls the shared business service, which keeps
// idempotency in the same transaction as the charge.
//
// Order of checks on POST /_luxel/event (cheapest and least revealing first):
//   rate limit → Fetch Metadata (Sprint 7) → Origin → Content-Type → size → session → CSRF →
//   grammar → protocol version → view → viewToken (signature, view, build, session, expiry)
//   → adapter (policy and object scope, input kinds, idempotency, resource versions, business
//   rules; one transaction for a write).
//
// Context binding (Sprint 7, Step 5): every event names its view in clear and carries the view
// token, whose MAC binds the view, the session and the BUILD of the view (the hash of its manifest,
// which covers the manifest version and the hashed URL of its compiled template). The gateway
// decodes event, field and row indices against the manifest of that build only: an index out of
// range, a token of another template or of another version is refused. Item and row keys are
// re-checked by the framework against the session's scope (object authorization).
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import {
  checkEventAnswer,
  decodeEventRequest,
  encodeErrorResponse,
  encodeEventResponse,
  type ErrorCode,
  errorRecoveryProblem,
  type PayloadValue,
  PROTOCOL_VERSION,
  parseJson,
  protocolCompatible,
  type Recovery,
  readRequestHead,
  type SourceOp,
  type StaticManifest,
  validateDynamicState,
  type ZoneState,
} from '@luxel-framework/protocol';
import {
  addressGroup,
  clientAddress,
  createMemoryReplayGuard,
  createRateLimiter,
  isSameOrigin,
  jsonLogger,
  type Logger,
  normalizeText,
  type RateLimitOptions,
  type RateLimiter,
  readBody,
  type ReplayGuard,
  redact,
  API_HEADERS,
  sendDynamic,
  sendJson,
  type TextNormalization,
} from './support.js';
import { timing } from './timing.js';
import { mintFormToken, mintViewToken, sessionBinding, type ViewKey, verifyFormToken, verifyViewToken } from './view-token.js';
import type { SessionPrincipal } from './session-store.js';
import type { EventRequest, TextValue, WireView } from '@luxel-framework/protocol';
import { answerMatchesState, countsInsertsItself, rowsHeld, stateWithinBounds, stepsOfOps, stepsWithinBounds, withoutEventId } from '@luxel-framework/server';

/** What the decoder needs from a manifest. */
export const wireView = (manifest: StaticManifest): WireView => ({
  viewId: manifest.viewId,
  zones: new Set(manifest.zones.map((z) => z.zoneId)),
  ...(manifest.addresses ? { addresses: manifest.addresses } : {}),
  ...(manifest.texts ? { texts: manifest.texts } : {}),
});

/* ------------------------------------------------------------------ */
/* Contracts                                                           */
/* ------------------------------------------------------------------ */

export interface GatewaySession {
  /** Opaque session id (from the HttpOnly cookie). Never logged in full, never in a token. */
  id: string;
  /** null for an anonymous session (only public views accept it). */
  userId: string | null;
  csrfToken: string;
  /** Sprint 7: the roles the session holds (the contract's event policies name them). */
  roles?: readonly string[];
}

/**
 * Resolves the Cookie header to a live session (anonymous or authenticated), or null. Sprint 8: it
 * may answer with a promise (sessions in PostgreSQL, for several nodes; ADR-035).
 */
export type SessionResolver = (cookieHeader: string | undefined) => GatewaySession | null | Promise<GatewaySession | null>;

/** Starts an anonymous session for a public view; returns it with its Set-Cookie value (or a promise of it). */
export type SessionStarter = () => { session: GatewaySession; setCookie: string } | Promise<{ session: GatewaySession; setCookie: string }>;

/** Sprint 11 (ADR-049): the longest an attempt waits for its account's next slot (accountLimit "delay"). */
export const ACCOUNT_DELAY_MAX_MS = 6_000;

export interface ViewEvent {
  event: string;
  /** Sprint 11 (ADR-049): the account's login limit is spent and the view's accountLimit is "handler". */
  throttled?: true;
  /** 0.9 (ADR-050): absent for a read (no effect, no idempotency); present for every write. */
  eventId?: string;
  stateVersion: number;
  payload: Record<string, PayloadValue>;
  /** The event's parameter (0.4): an item key, grammar-checked; the adapter checks it exists. */
  param?: string;
}

/**
 * The event an adapter receives. Sprint 12 (LUXEL-E055 at run time): for a read there is no event id,
 * and reading one throws a clear error (`'eventId' in event` is false); a hand-written adapter that
 * forwards ids to another service must make one for reads.
 */
function adapterEvent(message: EventRequest, throttled: boolean): ViewEvent {
  const event: ViewEvent = {
    event: message.event,
    ...(message.eventId ? { eventId: message.eventId } : {}),
    stateVersion: message.stateVersion,
    payload: message.payload as ViewEvent['payload'],
    ...(message.param === undefined ? {} : { param: message.param }),
    ...(throttled ? { throttled: true as const } : {}),
  };
  return message.eventId ? event : withoutEventId(event, `${message.viewId}/${message.event}`);
}

export type ViewEventResult =
  | {
      ok: true;
      /** 0.7: the view's version after the answer, derived from its resources (no "+1"). */
      stateVersion: number;
      /** Zone-level changes; a text may be a compiled message ([index, ...args], 0.6). */
      ops: SourceOp[];
      replayed: boolean;
      /** Ask the client to load another view (a viewId). */
      navigate?: string;
      /** Cookies the adapter must set (e.g. a rotated session after login). */
      setCookies?: string[];
      /**
       * Sprint 9 (logout): end this session in the session store (every node) and clear its cookie,
       * after the answer is decided. Needs `GatewayOptions.endSession`.
       */
      endSession?: true;
      /**
       * Sprint 10: sign this principal in. The framework opens a NEW session (new id, new CSRF
       * token), drops the one the request carried (no fixation) and sets the cookie; a handler never
       * touches cookies. Needs `GatewayOptions.signIn`.
       */
      signIn?: SessionPrincipal;
    }
  | { ok: false; code: ErrorCode; message: TextValue; recovery: Recovery; stateVersion?: number };

/** Sprint 7: what only the filled page shows (e.g. the options every row select lists). */
export type FillData = Record<string, { options: { key: string; text: string }[] }>;

export interface ViewAdapter {
  viewId: string;
  /** A public view accepts anonymous sessions (e.g. login). Default: authenticated only. */
  public?: boolean;
  load(session: GatewaySession): Promise<{ stateVersion: number; zones: Record<string, ZoneState>; fill?: FillData }>;
  handleEvent(session: GatewaySession, event: ViewEvent): Promise<ViewEventResult>;
  /** Sprint 12 (SEC-S12): whether this session may load the view (its load policy); asked before every load. */
  mayLoad?(session: GatewaySession): boolean | Promise<boolean>;
}

export interface GatewayOptions {
  views: readonly ViewAdapter[];
  /**
   * 0.6: the manifest of each view (event and field indices, the address table, message
   * templates). The host passes the validated manifests; views registered at run time (dynamic
   * surfaces) are added with `register`.
   */
  manifests: (viewId: string) => StaticManifest | undefined;
  resolveSession: SessionResolver;
  /** Needed only if a view is public. */
  startSession?: SessionStarter;
  /** First key signs view tokens; all verify (rotation). See parseViewKeys. */
  viewKeys: readonly ViewKey[];
  viewTokenTtlMs?: number;
  /**
   * The build of each view (e.g. its manifest hash), bound into the viewToken: tokens issued for
   * an older build stop verifying after a redeploy (TOKEN_INVALID → refresh). Default "dev".
   */
  buildId?: (viewId: string) => string;
  maxEventBytes?: number;
  /**
   * Sprint 8 (several nodes): a view this gateway does not know yet may be registered on demand
   * (a dynamic surface produced on another node, read from a shared store). Answers whether it was.
   */
  resolveView?: (viewId: string, session: GatewaySession) => Promise<boolean>;
  /**
   * Sprint 11 (red team RT-7): whether this session may use a view registered at run time (a dynamic
   * surface is projected for one session). A view this refuses is answered as not found.
   */
  mayUse?: (viewId: string, session: GatewaySession) => boolean | Promise<boolean>;
  rateLimit?: RateLimitOptions;
  /** Sprint 9 (ADR-040): a rate limiter (shared across nodes, or not); default in memory from `rateLimit`. */
  rateLimiter?: RateLimiter;
  /**
   * Sprint 12 (red team RT-6): the limiter for page and state loads, per session (`l:s:…`) or, without
   * one, per address (`l:a:…`). Default: its own in-memory limiter from `rateLimit`. luxel-host passes
   * its configured limiter, so loads are global across nodes whenever that limiter is shared.
   */
  loadRateLimiter?: RateLimiter;
  /**
   * Sprint 12 (red team RT-13): the normalization of a view's text inputs, by input name. A view's
   * identity input (static or sign-in views) is NFKC unless listed as 'none'.
   */
  normalizeInputs?: (viewId: string) => Record<string, TextNormalization> | undefined;
  /** Sprint 9 (logout): ends a session in the store and returns the Set-Cookie that clears it. */
  endSession?: (session: GatewaySession) => Promise<string>;
  /**
   * Sprint 12.3 (C15): where the answer to a sign-out form (`<Logout>`) redirects: a path of this
   * origin in the grammar of `logoutRedirectTarget` (anything else throws), fixed when the gateway is
   * created (luxel-host: the build's `logout`). Without it the
   * sign-out route accepts no form, as before. Needs `endSession`.
   */
  logoutRedirect?: string;
  /** Sprint 10: opens a new session for a principal, dropping `previous`; returns its Set-Cookie. */
  signIn?: (previous: GatewaySession | null, principal: SessionPrincipal) => Promise<string>;
  /**
   * Sprint 10 (ADR-046): the static public views (served the same to everyone, no session before
   * login), with the input that names the account for the login rate limit.
   */
  staticViews?: (viewId: string) => { identity?: string; accountLimit?: 'refuse' | 'delay' | 'handler' } | undefined;
  /**
   * Sprint 11 (red team RT-1): the sign-in views that are not static (a public view with an
   * `identity`): their events from anonymous sessions get the same per-account limit as a static
   * form, with its `accountLimit`.
   */
  signInViews?: (viewId: string) => { identity?: string; accountLimit?: 'refuse' | 'delay' | 'handler' } | undefined;
  /**
   * Sprint 11 (RT-1): events from anonymous sessions on public views (a sign-in form), per client
   * address (IPv6 per /64). Default in memory: a burst of 30, then one per second.
   */
  anonymousRateLimiter?: RateLimiter;
  /**
   * Sprint 11 (RT-2): anonymous sessions started per client address. Default in memory: a burst of
   * 600, then 10 per second (a flood of visits cannot fill the session store).
   */
  sessionStartLimiter?: RateLimiter;
  /** Lifetime of a static view's form token. Default 120 000 ms (it is asked for right before a send). */
  formTokenTtlMs?: number;
  /** Spends each form token once. Default in memory (one node); several nodes need a shared one. */
  replayGuard?: ReplayGuard;
  /**
   * The login rate limit of static views: one bucket per client address and one per account (the
   * `identity` input). Default in memory, 10 attempts then one every 6 s; several nodes need a
   * shared one.
   */
  publicRateLimiter?: RateLimiter;
  logger?: Logger;
  now?: () => number;
}

const PREFIX = '/_luxel/';
/**
 * Sprint 10 (ADR-046): what a static view's load and handlers see when the request has no session.
 * No id, no user, no CSRF token: nothing to fix, steal or store.
 */
export const STATIC_SESSION: GatewaySession = Object.freeze({ id: '', userId: null, csrfToken: '' });
const shortHash = (label: string, value: string) => createHash('sha256').update(`${label}:${value}`).digest('base64url').slice(0, 22);
const VIEW_PATH = /^\/_luxel\/view\/([a-z][a-z0-9-]{0,62})$/;

/* ------------------------------------------------------------------ */
/* Gateway                                                             */
/* ------------------------------------------------------------------ */

/**
 * Sprint 12.3 (C15): the grammar of the sign-out redirect, "/<variant>/<view>": an absolute path of
 * this origin with exactly two segments of lowercase names. No scheme, no host ("//", "/\\"), no
 * query, no fragment, no dots, no encoding. The one definition: `createGateway` refuses any other
 * `logoutRedirect`, and luxel-host reads its config's `logout` with it.
 */
export function logoutRedirectTarget(value: unknown): { variant: string; view: string } | null {
  const parts = typeof value === 'string' ? /^\/([a-z][a-z0-9-]{0,62})\/([a-z][a-z0-9-]{0,62})$/.exec(value) : null;
  return parts ? { variant: parts[1] as string, view: parts[2] as string } : null;
}

export function createGateway(options: GatewayOptions) {
  // Sprint 12.3 (C15): the value goes into `Location` as it is, so it is checked before anything is served.
  if (options.logoutRedirect !== undefined && !logoutRedirectTarget(options.logoutRedirect)) throw new Error('createGateway: "logoutRedirect" must be "/<variant>/<view>", a path of this origin (no scheme, host, query or fragment)');
  const views = new Map(options.views.map((view) => [view.viewId, view]));
  /** Views registered at run time (dynamic surfaces, ADR-017) and their manifests. */
  const dynamic = new Map<string, StaticManifest>();
  const manifestOf = (viewId: string) => dynamic.get(viewId) ?? options.manifests(viewId);
  /**
   * Sprint 12.3 (C14): every state an adapter gives passes here before it is sent or fills a page,
   * whoever wrote the adapter: a collection over the bound its view's manifest declares (maxItems) is
   * refused whole (the request fails; the failure is logged with the collection, the count and the bound).
   */
  const withinBounds = (viewId: string, zones: Record<string, ZoneState>): void => {
    // A view registered without a manifest declares no collection (and no bound): the host gives the
    // validated manifest of every view it serves, and an event of a view without one is refused (404).
    const manifest = manifestOf(viewId);
    if (manifest) stateWithinBounds(manifest, zones);
  };
  // The gateway answers API calls only (API_HEADERS, ADR-006); documents and their CSP are the
  // host's (one per page since Sprint 6: the hashes of the modules that page may run).
  const ttl = options.viewTokenTtlMs ?? 15 * 60_000;
  const maxBytes = options.maxEventBytes ?? 16 * 1024;
  const limiter: RateLimiter = options.rateLimiter ?? createRateLimiter(options.rateLimit ?? { capacity: 30, refillPerSecond: 10 });
  const loadLimiter: RateLimiter = options.loadRateLimiter ?? createRateLimiter(options.rateLimit ?? { capacity: 30, refillPerSecond: 10 });
  const log = options.logger ?? jsonLogger;
  const now = options.now ?? Date.now;
  if (options.viewKeys.length === 0) throw new Error('at least one view key is required');

  const replay: ReplayGuard = options.replayGuard ?? createMemoryReplayGuard();
  const publicLimiter: RateLimiter = options.publicRateLimiter ?? createRateLimiter({ capacity: 10, refillPerSecond: 1 / 6 });
  const formTtl = options.formTokenTtlMs ?? 120_000;
  const anonymousLimiter: RateLimiter = options.anonymousRateLimiter ?? createRateLimiter({ capacity: 30, refillPerSecond: 1 });
  const sessionStarts: RateLimiter = options.sessionStartLimiter ?? createRateLimiter({ capacity: 600, refillPerSecond: 10 });
  const addressKey = (req: IncomingMessage) => addressGroup(clientAddress(req));
  const isStatic = (viewId: string) => options.staticViews?.(viewId);
  const buildOf = options.buildId ?? (() => 'dev');
  const mintForm = (viewId: string): string => {
    const issuedAt = now();
    return mintFormToken(options.viewKeys, { viewId, buildId: buildOf(viewId), nonce: randomBytes(16).toString('base64url'), issuedAt, expiresAt: issuedAt + formTtl });
  };
  const mint = (session: GatewaySession, viewId: string): string => {
    const issuedAt = now();
    return timing().span('token', () => mintViewToken(options.viewKeys, {
      viewId,
      buildId: buildOf(viewId),
      sessionBinding: sessionBinding(session.id),
      issuedAt,
      expiresAt: issuedAt + ttl,
    }));
  };

  /** Every response leaves through here: protocol-validated, logged, with headers. */
  function respond(
    res: ServerResponse,
    status: number,
    body: unknown,
    context: { reqId: string; started: number; path: string; session?: GatewaySession | null; eventId?: string; token?: string; code?: string },
    extra: Record<string, string | string[]> = {},
  ): void {
    sendJson(res, status, body, { ...API_HEADERS, ...extra });
    log(status >= 500 ? 'error' : status >= 400 ? 'warn' : 'info', 'luxel.request', {
      reqId: context.reqId,
      path: context.path,
      status,
      ms: now() - context.started,
      session: context.session ? redact(sessionBinding(context.session.id)) : undefined,
      eventId: context.eventId,
      code: context.code,
    });
  }

  function error(
    res: ServerResponse,
    status: number,
    code: ErrorCode,
    message: TextValue,
    recovery: Recovery,
    context: Parameters<typeof respond>[3],
    extras: { stateVersion?: number; retryAfterMs?: number } = {},
    headersExtra: Record<string, string> = {},
  ): void {
    if (errorRecoveryProblem(code, recovery, extras.retryAfterMs !== undefined)) throw new Error(`gateway: illegal recovery ${recovery} for ${code}`);
    sendDynamic(res, status, Buffer.from(encodeErrorResponse({ code, message, recovery, ...extras })), 'application/json; charset=utf-8', { ...API_HEADERS, ...headersExtra });
    log(status >= 500 ? 'error' : 'warn', 'luxel.request', {
      reqId: context.reqId,
      path: context.path,
      status,
      ms: now() - context.started,
      session: context.session ? redact(sessionBinding(context.session.id)) : undefined,
      eventId: context.eventId,
      code,
    });
  }

  async function handleView(req: IncomingMessage, res: ServerResponse, viewId: string, context: Parameters<typeof respond>[3]) {
    if (req.method !== 'GET') return error(res, 405, 'VALIDATION', 'Método no permitido.', 'none', context, {}, { Allow: 'GET' });
    // Sprint 7: the state of a view is read by the runtime of its own page only.
    if (!fetchMetadataAllows(req, false)) return error(res, 403, 'FORBIDDEN', 'Origen no permitido.', 'none', context);
    const view = views.get(viewId);
    if (view && isStatic(viewId)) {
      // Sprint 10 (ADR-046): a static view's state is the same for everyone; the answer carries a
      // fresh, single-use form token and opens no session (no cookie is read or set).
      const bucket = await limiter.take(`a:${addressKey(req)}`);
      if (!bucket.ok) return error(res, 429, 'RATE_LIMITED', 'Demasiadas solicitudes.', 'retry', context, { retryAfterMs: bucket.retryAfterMs }, { 'Retry-After': String(Math.ceil(bucket.retryAfterMs / 1000)) });
      const { stateVersion, zones } = await view.load(STATIC_SESSION);
      const body = { vsa: PROTOCOL_VERSION, type: 'DynamicState', viewId, stateVersion, viewToken: mintForm(viewId), zones };
      const checked = validateDynamicState(body);
      if (!checked.ok) throw new Error(`adapter ${viewId} produced an invalid DynamicState: ${JSON.stringify(checked.errors)}`);
      withinBounds(viewId, checked.value.zones);
      return respond(res, 200, body, context);
    }
    let session = await options.resolveSession(req.headers.cookie);
    const extra: Record<string, string> = {};
    if (view?.public && !session && options.startSession) {
      // Sprint 11 (RT-2): anonymous sessions are not free to create in bulk.
      const start = await sessionStarts.take(`n:${addressKey(req)}`);
      if (!start.ok) return error(res, 429, 'RATE_LIMITED', 'Demasiadas solicitudes.', 'retry', context, { retryAfterMs: start.retryAfterMs }, { 'Retry-After': String(Math.ceil(start.retryAfterMs / 1000)) });
      const started = await options.startSession();
      session = started.session;
      extra['Set-Cookie'] = started.setCookie;
    }
    if (!session || (!view?.public && !session.userId)) return error(res, 401, 'UNAUTHENTICATED', 'Sesión no válida.', 'none', context);
    // Sprint 12 (red team RT-6): a state load takes a token of the session's load bucket.
    const load = await loadLimiter.take(`l:s:${sessionBinding(session.id)}`);
    if (!load.ok) return error(res, 429, 'RATE_LIMITED', 'Demasiadas solicitudes.', 'retry', { ...context, session }, { retryAfterMs: load.retryAfterMs }, { 'Retry-After': String(Math.ceil(load.retryAfterMs / 1000)) });
    const known = view ?? (options.resolveView && (await options.resolveView(viewId, session)) ? views.get(viewId) : undefined);
    if (!known || !(await usable(viewId, session))) return error(res, 404, 'NOT_FOUND', 'Vista no encontrada.', 'none', { ...context, session });
    // Sprint 12 (SEC-S12): the view's load policy (roles), before its load runs.
    if (known.mayLoad && !(await known.mayLoad(session))) return error(res, 403, 'FORBIDDEN', 'Vista no permitida.', 'none', { ...context, session });
    const { stateVersion, zones } = await known.load(session);
    const body = { vsa: PROTOCOL_VERSION, type: 'DynamicState', viewId, stateVersion, viewToken: mint(session, viewId), zones };
    const checked = validateDynamicState(body);
    if (!checked.ok) throw new Error(`adapter ${viewId} produced an invalid DynamicState: ${JSON.stringify(checked.errors)}`);
    withinBounds(viewId, checked.value.zones);
    // The CSRF token travels in a header of this same-origin, no-store response, so no
    // public resource (boot page, manifest) ever has to carry it. Sprint 8 (SEC-CACHE, S8-1): the
    // answer varies by session, like a filled page: `Vary: Cookie`, so a shared cache that ignores
    // Cache-Control but honours Vary still never serves one session's state to another.
    respond(res, 200, body, { ...context, session }, { ...extra, 'X-Luxel-CSRF': session.csrfToken, Vary: 'Cookie' });
  }

  async function handleEvent(req: IncomingMessage, res: ServerResponse, context: Parameters<typeof respond>[3]) {
    if (req.method !== 'POST') return error(res, 405, 'VALIDATION', 'Método no permitido.', 'none', context, {}, { Allow: 'POST' });
    // Sprint 9 (SEC-S9): an event has no query string. Whatever a URL carries (a token put there by
    // mistake or by an attacker) is refused, not read: URLs end up in logs, history and Referer.
    if ((req.url ?? '').includes('?')) {
      req.resume();
      return error(res, 400, 'VALIDATION', 'Mensaje inválido (URL).', 'none', context);
    }

    const session = await options.resolveSession(req.headers.cookie);
    // Sprint 9: the key never carries the session id (a shared limiter keeps keys in a table).
    const bucket = await limiter.take(session ? `s:${sessionBinding(session.id)}` : `a:${addressKey(req)}`);
    if (!bucket.ok) {
      req.resume();
      return error(res, 429, 'RATE_LIMITED', 'Demasiadas solicitudes.', 'retry', context, { retryAfterMs: bucket.retryAfterMs }, {
        'Retry-After': String(Math.ceil(bucket.retryAfterMs / 1000)),
      });
    }
    // Sprint 7: Fetch Metadata first (a browser tells where the request comes from), then Origin.
    if (!fetchMetadataAllows(req, true) || !isSameOrigin(req)) {
      req.resume();
      return error(res, 403, 'FORBIDDEN', 'Origen no permitido.', 'none', context);
    }
    if (!(req.headers['content-type'] ?? '').startsWith('application/json')) {
      req.resume();
      return error(res, 415, 'VALIDATION', 'Se espera application/json.', 'none', context);
    }
    const body = await readBody(req, maxBytes);
    if (!body.ok) return error(res, 413, 'PAYLOAD_TOO_LARGE', 'Solicitud demasiado grande.', 'none', context, {}, { Connection: 'close' });
    const parsed = parseJson(body.text);
    const head = parsed.ok ? readRequestHead(parsed.value) : parsed;
    // Sprint 10 (ADR-046): a static view's form has no session before login; its own checks.
    const staticSpec = head.ok ? isStatic(head.value.viewId) : undefined;
    if (head.ok && staticSpec) return handleStaticEvent(req, res, context, head.value, staticSpec, session);
    if (!session) return error(res, 401, 'UNAUTHENTICATED', 'Sesión no válida.', 'none', context);
    const csrf = req.headers['x-csrf-token'];
    if (typeof csrf !== 'string' || !constantTimeEqual(csrf, session.csrfToken)) {
      return error(res, 403, 'FORBIDDEN', 'Token CSRF ausente o inválido.', 'none', { ...context, session });
    }

    if (!head.ok) {
      // A 0.5-or-older runtime sends a JSON object: answer INCOMPATIBLE in the format it reads,
      // so it loads the page again (and gets the 0.6 runtime).
      const legacyVsa = 'legacy' in head ? (head as unknown as { vsa: string | null }).vsa : null;
      if (legacyVsa && !protocolCompatible(PROTOCOL_VERSION, legacyVsa)) {
        const legacy = { vsa: legacyVsa, type: 'ErrorResponse', code: 'INCOMPATIBLE', message: 'Versión de protocolo no soportada.', recovery: 'full-sync' };
        return void respond(res, 400, legacy, { ...context, session, code: 'INCOMPATIBLE' });
      }
      return error(res, 400, 'VALIDATION', `Mensaje inválido (${head.errors[0]?.path ?? '$'}).`, 'none', { ...context, session });
    }
    if (!protocolCompatible(PROTOCOL_VERSION, head.value.vsa)) {
      return error(res, 400, 'INCOMPATIBLE', `Versión de protocolo ${head.value.vsa} no soportada (gateway ${PROTOCOL_VERSION}).`, 'full-sync', { ...context, session });
    }
    // 0.8.1 (Sprint 10): a 0.8.0 runtime names the view token's header X-Luxel-View. Refused even
    // beside a valid Avt (a request carries one context); INCOMPATIBLE makes an old page load again.
    if (req.headers['x-luxel-view'] !== undefined) {
      return error(res, 400, 'INCOMPATIBLE', 'Cabecera de contexto obsoleta. Vuelve a cargar la página.', 'full-sync', { ...context, session });
    }
    if (!views.has(head.value.viewId) && options.resolveView && /^[a-z][a-z0-9-]{0,62}$/.test(head.value.viewId)) await options.resolveView(head.value.viewId, session);
    const view = views.get(head.value.viewId);
    const manifest = manifestOf(head.value.viewId);
    if (!view || !manifest || !(await usable(head.value.viewId, session))) return error(res, 404, 'NOT_FOUND', 'Vista no encontrada.', 'none', { ...context, session });
    // 0.8 (Sprint 9, ADR-042): the view token is a request header, never the body or the URL.
    // 0.8.1 (Sprint 10, ADR-046): its name is `Avt`; the 0.8.0 name is refused (checked above).
    const decoded = decodeEventRequest(head.value, manifest, req.headers['avt']);
    if (!decoded.ok) return error(res, 400, 'VALIDATION', `Mensaje inválido (${decoded.errors[0]?.path ?? '$'}).`, 'none', { ...context, session });
    const message = normalized(decoded.value);
    const ctx = { ...context, session, ...(message.eventId ? { eventId: message.eventId } : {}), token: message.viewToken };
    if (!view.public && !session.userId) return error(res, 401, 'UNAUTHENTICATED', 'Sesión no válida.', 'none', ctx);

    const verified = verifyViewToken(options.viewKeys, message.viewToken, {
      viewId: message.viewId,
      buildId: buildOf(message.viewId),
      sessionBinding: sessionBinding(session.id),
      now: now(),
    });
    if (!verified.ok) {
      return verified.reason === 'expired'
        ? error(res, 401, 'TOKEN_EXPIRED', 'La vista caducó. Vuelve a cargarla.', 'refresh', ctx)
        : error(res, 403, 'TOKEN_INVALID', 'Token de vista inválido.', 'refresh', ctx);
    }
    // The stateVersion is not in the token (ADR-007): the adapter checks it against the store,
    // in the same transaction as the change (STATE_CONFLICT → refresh).

    // Sprint 11 (red team RT-1): an anonymous session acting on a public view (a sign-in form that
    // is not static) is limited per address, and per account when the view names its identity.
    let throttled = false;
    if (view.public && !session.userId) {
      const limited = await signInLimits(message, signInSpec(message.viewId), anonymousLimiter, `s:${shortHash('addr', addressKey(req))}`);
      if (limited.refused) return error(res, 429, 'RATE_LIMITED', 'Demasiados intentos. Espera un momento.', 'retry', ctx, { retryAfterMs: limited.refused }, { 'Retry-After': String(Math.ceil(limited.refused / 1000)) });
      throttled = limited.throttled;
    }
    const result = await view.handleEvent(session, adapterEvent(message, throttled));
    if (!result.ok) {
      // Sprint 7: the framework's authorization refusals keep their HTTP meaning.
      const status = { STATE_CONFLICT: 409, INSUFFICIENT_FUNDS: 422, IDEMPOTENCY_MISMATCH: 409, VALIDATION: 400, FORBIDDEN: 403, UNAUTHENTICATED: 401, NOT_FOUND: 404 }[result.code as string] ?? 400;
      return error(res, status, result.code, result.message, result.recovery, ctx, result.stateVersion === undefined ? {} : { stateVersion: result.stateVersion });
    }
    if (!Number.isSafeInteger(result.stateVersion) || result.stateVersion < 0) throw new Error(`adapter ${message.viewId}: a state version is a non-negative safe integer`);
    // Sprint 12.3 (C14): the same bound on the answer's ops, for every adapter (a hand-written one too).
    // An insert into a list the answer did not give whole is counted on the view's state after the
    // event: an adapter the factory built did it inside the handler's transaction (`countsInsertsItself`,
    // a registry private to @luxel-framework/server: no adapter object can claim it); for any
    // other adapter the gateway loads the state here, after the adapter returned (what it wrote stays).
    // A list the event carried as its rows input is counted exactly, without a load.
    const pending = stepsWithinBounds(manifest, stepsOfOps(result.ops), { held: rowsHeld(manifest, message.event, message.payload) });
    if (pending.size && !countsInsertsItself(view)) answerMatchesState(manifest, pending, (await view.load(session)).zones);
    // Encoding resolves every zone to its address and fails on a zone the view does not have;
    // the result is decoded and checked like the runtime does before it is sent.
    const answer = encodeEventResponse(
      {
        stateVersion: result.stateVersion,
        ops: result.ops,
        // Re-issued only in the last third of its lifetime: otherwise the client keeps its token.
        ...(verified.expiresAt - now() < ttl / 3 ? { viewToken: mint(session, message.viewId) } : {}),
        ...(result.navigate === undefined ? {} : { navigate: result.navigate }),
        replayed: result.replayed,
      },
      manifest.addresses,
    );
    const self = checkEventAnswer(wireView(manifest), JSON.parse(answer), message.eventId ?? '');
    if (!self.ok) throw new Error(`adapter ${message.viewId} produced an invalid answer: ${JSON.stringify(self.errors)}`);
    const cookies = [...(result.setCookies ?? [])];
    if (result.signIn) {
      if (!options.signIn) throw new Error(`adapter ${message.viewId}: signIn needs a session store`);
      cookies.push(await options.signIn(session, result.signIn));
    }
    if (result.endSession) {
      if (!options.endSession) throw new Error(`adapter ${message.viewId}: endSession needs a session store`);
      cookies.push(await options.endSession(session));
    }
    sendDynamic(res, 200, Buffer.from(answer), 'application/json; charset=utf-8', { ...API_HEADERS, ...(cookies.length ? { 'Set-Cookie': cookies } : {}) });
    log('info', 'luxel.request', { reqId: ctx.reqId, path: ctx.path, status: 200, ms: now() - ctx.started, session: redact(sessionBinding(session.id)), eventId: ctx.eventId });
  }

  /**
   * Sprint 10 (ADR-046): an event of a static public view (a login form), sent without a session.
   * In place of the session and its CSRF token: the request must come from a same-origin script of
   * a browser (Origin AND Fetch Metadata, both required here), carry the `Avt` header (a custom
   * header: a cross-origin page needs a preflight, never granted) holding a form token this gateway
   * issued for this form and build less than `formTokenTtlMs` ago, never used before (the replay
   * guard spends it), within the login rate limit per address and per account.
   */
  /** Sprint 11 (RT-7): a view registered at run time is usable only by the sessions the host allows. */
  const usable = async (viewId: string, session: GatewaySession) => !dynamic.has(viewId) || !options.mayUse || (await options.mayUse(viewId, session));
  const signInSpec = (viewId: string) => isStatic(viewId) ?? options.signInViews?.(viewId);
  /** Sprint 12 (RT-13): the event's text inputs, normalized as the view says (identity: NFKC by default). */
  function normalized<T extends { viewId: string; payload: Record<string, PayloadValue> }>(message: T): T {
    const modes: Record<string, TextNormalization> = { ...options.normalizeInputs?.(message.viewId) };
    const identity = signInSpec(message.viewId)?.identity;
    if (identity && modes[identity] === undefined) modes[identity] = 'NFKC';
    const names = Object.keys(modes).filter((name) => modes[name] !== 'none' && typeof message.payload[name] === 'string');
    if (names.length === 0) return message;
    const payload = { ...message.payload };
    for (const name of names) payload[name] = normalizeText(payload[name] as string, modes[name] as TextNormalization);
    return { ...message, payload };
  }
  /**
   * The sign-in limits (static forms, and non-static sign-in views from anonymous sessions): the
   * address bucket (on `addressLimiter`) always refuses; the account bucket (the `identity` input,
   * trimmed and lower-cased, hashed; on the public limiter) follows `accountLimit`: refuse
   * (default), delay (Sprint 11, red team RT-3: the attempt waits for the account's next slot, at
   * most 6 s, then goes on; nothing an attacker can hold) or handler (it goes on with `throttled`).
   * Returns the retry delay of a refusal, or whether the attempt is throttled.
   */
  async function signInLimits(message: { viewId: string; payload: Record<string, PayloadValue> }, spec: { identity?: string; accountLimit?: 'refuse' | 'delay' | 'handler' } | undefined, addressLimiter: RateLimiter, addressBucket: string): Promise<{ refused?: number; throttled: boolean }> {
    const address = await addressLimiter.take(addressBucket);
    if (!address.ok) return { refused: address.retryAfterMs, throttled: false };
    const named = spec?.identity ? message.payload[spec.identity] : undefined;
    if (typeof named !== 'string' || named.trim() === '') return { throttled: false };
    const account = await publicLimiter.take(`i:${shortHash('identity', `${message.viewId}|${named.trim().toLowerCase()}`)}`);
    if (account.ok) return { throttled: false };
    if (spec?.accountLimit === 'handler') return { throttled: true };
    if (spec?.accountLimit === 'delay' && account.retryAfterMs <= ACCOUNT_DELAY_MAX_MS) {
      await new Promise((r) => setTimeout(r, account.retryAfterMs));
      return { throttled: false };
    }
    return { refused: account.retryAfterMs, throttled: false };
  }
  async function handleStaticEvent(req: IncomingMessage, res: ServerResponse, context: Parameters<typeof respond>[3], head: { vsa: string; viewId: string; body: unknown[] }, spec: { identity?: string; accountLimit?: 'refuse' | 'delay' | 'handler' }, cookieSession: GatewaySession | null) {
    // Sprint 11 (ADR-049): a browser that sends no Fetch Metadata (before Chrome/Edge 76/79, Firefox 90,
    // Safari 16.4) cannot use a static form; it is told so (the same 403, a message that says why).
    if (req.headers['sec-fetch-site'] === undefined) return error(res, 403, 'FORBIDDEN', 'Este formulario necesita un navegador actual (Fetch Metadata). Actualízalo o usa otro navegador.', 'none', context);
    if (req.headers['sec-fetch-site'] !== 'same-origin' || !isSameOrigin(req)) return error(res, 403, 'FORBIDDEN', 'Origen no permitido.', 'none', context);
    if (!protocolCompatible(PROTOCOL_VERSION, head.vsa)) return error(res, 400, 'INCOMPATIBLE', `Versión de protocolo ${head.vsa} no soportada (gateway ${PROTOCOL_VERSION}).`, 'full-sync', context);
    if (req.headers['x-luxel-view'] !== undefined) return error(res, 400, 'INCOMPATIBLE', 'Cabecera de contexto obsoleta. Vuelve a cargar la página.', 'full-sync', context);
    const view = views.get(head.viewId);
    const manifest = manifestOf(head.viewId);
    if (!view || !manifest) return error(res, 404, 'NOT_FOUND', 'Vista no encontrada.', 'none', context);
    const decoded = decodeEventRequest(head as Parameters<typeof decodeEventRequest>[0], manifest, req.headers['avt']);
    if (!decoded.ok) return error(res, 400, 'VALIDATION', `Mensaje inválido (${decoded.errors[0]?.path ?? '$'}).`, 'none', context);
    const message = normalized(decoded.value);
    const ctx = { ...context, ...(message.eventId ? { eventId: message.eventId } : {}) };
    const verified = verifyFormToken(options.viewKeys, message.viewToken, { viewId: message.viewId, buildId: buildOf(message.viewId), now: now() });
    if (!verified.ok) {
      return verified.reason === 'expired'
        ? error(res, 401, 'TOKEN_EXPIRED', 'El formulario caducó. Vuelve a intentarlo.', 'refresh', ctx)
        : error(res, 403, 'TOKEN_INVALID', 'Token de formulario inválido.', 'refresh', ctx);
    }
    // The login rate limit: the client's address, and the account it names (case-insensitive).
    const limited = await signInLimits(message, spec, publicLimiter, `p:${shortHash('addr', addressKey(req))}`);
    if (limited.refused) return error(res, 429, 'RATE_LIMITED', 'Demasiados intentos. Espera un momento.', 'retry', ctx, { retryAfterMs: limited.refused }, { 'Retry-After': String(Math.ceil(limited.refused / 1000)) });
    const throttled = limited.throttled;
    // Single use: the nonce is spent now, whatever the handler answers.
    if (!(await replay.claim(shortHash('form', verified.nonce), verified.expiresAt))) return error(res, 403, 'TOKEN_INVALID', 'Token de formulario inválido.', 'refresh', ctx);

    // A session the request already carries (signed in, or anonymous from another page) is passed
    // so that signing in drops it; otherwise the handler sees no session at all.
    const session = cookieSession ?? STATIC_SESSION;
    const result = await view.handleEvent(session, adapterEvent(message, throttled));
    if (!result.ok) {
      const status = { STATE_CONFLICT: 409, INSUFFICIENT_FUNDS: 422, IDEMPOTENCY_MISMATCH: 409, VALIDATION: 400, FORBIDDEN: 403, UNAUTHENTICATED: 401, NOT_FOUND: 404 }[result.code as string] ?? 400;
      return error(res, status, result.code, result.message, result.recovery, ctx, result.stateVersion === undefined ? {} : { stateVersion: result.stateVersion });
    }
    if (!Number.isSafeInteger(result.stateVersion) || result.stateVersion < 0) throw new Error(`adapter ${message.viewId}: a state version is a non-negative safe integer`);
    // Sprint 12.3 (C14): the same bound on the answer's ops, for every adapter (a hand-written one too).
    // An insert into a list the answer did not give whole is counted on the view's state after the
    // event: an adapter the factory built did it inside the handler's transaction (`countsInsertsItself`,
    // a registry private to @luxel-framework/server: no adapter object can claim it); for any
    // other adapter the gateway loads the state here, after the adapter returned (what it wrote stays).
    // A list the event carried as its rows input is counted exactly, without a load.
    const pending = stepsWithinBounds(manifest, stepsOfOps(result.ops), { held: rowsHeld(manifest, message.event, message.payload) });
    if (pending.size && !countsInsertsItself(view)) answerMatchesState(manifest, pending, (await view.load(session)).zones);
    // No token is re-issued: the page asks for a new form token before its next send.
    const answer = encodeEventResponse({ stateVersion: result.stateVersion, ops: result.ops, ...(result.navigate === undefined ? {} : { navigate: result.navigate }), replayed: result.replayed }, manifest.addresses);
    const self = checkEventAnswer(wireView(manifest), JSON.parse(answer), message.eventId ?? '');
    if (!self.ok) throw new Error(`adapter ${message.viewId} produced an invalid answer: ${JSON.stringify(self.errors)}`);
    const cookies = [...(result.setCookies ?? [])];
    if (result.signIn) {
      if (!options.signIn) throw new Error(`adapter ${message.viewId}: signIn needs a session store`);
      cookies.push(await options.signIn(cookieSession, result.signIn));
    }
    if (result.endSession) throw new Error(`adapter ${message.viewId}: a static view has no session to end`);
    sendDynamic(res, 200, Buffer.from(answer), 'application/json; charset=utf-8', { ...API_HEADERS, ...(cookies.length ? { 'Set-Cookie': cookies } : {}) });
    log('info', 'luxel.request', { reqId: ctx.reqId, path: ctx.path, status: 200, ms: now() - ctx.started, eventId: ctx.eventId });
  }

  /**
   * Sprint 9 (logout, ADR-039): POST /_luxel/logout ends the session in the store (every node) and
   * clears its cookie. Not a business event (decision 11 keeps those on /_luxel/event); the same
   * checks as an event: rate limit, Fetch Metadata, Origin, session, CSRF header. No body is read.
   *
   * Sprint 12.3 (C15): the same route also answers the form of a `<Logout>`, which a browser submits
   * on its own (no script, so no CSRF header). A request that says it is a navigation
   * (`Sec-Fetch-Mode: navigate`, refused here until now) is that form's, and is held to the form's
   * own checks (`logoutFormAllowed`); every other request keeps the checks above, unchanged. The
   * form's answer is 303 to `logoutRedirect`, a constant: nothing of the request (URL, body, headers)
   * is read to build it. No session to end (signed out already, an expired cookie): the same 303 and
   * nothing else, so pressing the button twice is harmless.
   */
  async function handleLogout(req: IncomingMessage, res: ServerResponse, context: Parameters<typeof respond>[3]) {
    req.resume();
    if (req.method !== 'POST') return error(res, 405, 'VALIDATION', 'Método no permitido.', 'none', context, {}, { Allow: 'POST' });
    if (!options.endSession) return error(res, 404, 'NOT_FOUND', 'No encontrado.', 'none', context);
    const session = await options.resolveSession(req.headers.cookie);
    const bucket = await limiter.take(session ? `s:${sessionBinding(session.id)}` : `a:${addressKey(req)}`);
    if (!bucket.ok) return error(res, 429, 'RATE_LIMITED', 'Demasiadas solicitudes.', 'retry', context, { retryAfterMs: bucket.retryAfterMs }, { 'Retry-After': String(Math.ceil(bucket.retryAfterMs / 1000)) });
    if (req.headers['sec-fetch-mode'] === 'navigate') {
      if (options.logoutRedirect === undefined || !logoutFormAllowed(req)) return error(res, 403, 'FORBIDDEN', 'Origen no permitido.', 'none', context);
      const cleared = session ? await options.endSession(session) : undefined;
      res.writeHead(303, { ...API_HEADERS, Location: options.logoutRedirect, 'Content-Length': '0', ...(cleared === undefined ? {} : { 'Set-Cookie': cleared, 'Clear-Site-Data': '"cache"' }) }).end();
      log('info', 'luxel.logout', { reqId: context.reqId, path: context.path, status: 303, ms: now() - context.started, session: session ? redact(sessionBinding(session.id)) : undefined });
      return;
    }
    if (!fetchMetadataAllows(req, true) || !isSameOrigin(req)) return error(res, 403, 'FORBIDDEN', 'Origen no permitido.', 'none', context);
    if (!session) return error(res, 401, 'UNAUTHENTICATED', 'Sesión no válida.', 'none', context);
    const csrf = req.headers['x-csrf-token'];
    if (typeof csrf !== 'string' || !constantTimeEqual(csrf, session.csrfToken)) return error(res, 403, 'FORBIDDEN', 'Token CSRF ausente o inválido.', 'none', { ...context, session });
    const cleared = await options.endSession(session);
    res.writeHead(204, { ...API_HEADERS, 'Set-Cookie': cleared, 'Clear-Site-Data': '"cache"' }).end();
    log('info', 'luxel.logout', { reqId: context.reqId, path: context.path, status: 204, ms: now() - context.started, session: redact(sessionBinding(session.id)) });
  }

  return {
    /** A view generated at run time (a dynamic surface, checked by luxel check before this). */
    register(adapter: ViewAdapter, manifest: StaticManifest): void {
      if (adapter.viewId !== manifest.viewId) throw new Error('register: adapter and manifest of different views');
      if (views.has(adapter.viewId) && !dynamic.has(adapter.viewId)) throw new Error(`register: "${adapter.viewId}" is a compiled view`);
      views.set(adapter.viewId, adapter);
      dynamic.set(adapter.viewId, manifest);
    },
    unregister(viewId: string): void {
      if (!dynamic.has(viewId)) return;
      dynamic.delete(viewId);
      views.delete(viewId);
    },

    /**
     * For a host that fills pages (slot projection): the session of a page request, starting an
     * anonymous one when every view of the page is public. null when the page cannot be shown.
     */
    /**
     * Sprint 12 (red team RT-6): a page load (luxel-host) takes a token of the load bucket of its
     * session, or of its address when it has none (a static page, a first visit).
     */
    takeLoad(req: IncomingMessage, session: GatewaySession | null) {
      return loadLimiter.take(session ? `l:s:${sessionBinding(session.id)}` : `l:a:${addressKey(req)}`);
    },
    async pageSession(cookieHeader: string | undefined, viewIds: readonly string[], resolved?: GatewaySession | null, address?: string): Promise<{ session: GatewaySession; setCookie?: string } | { limited: number } | { forbidden: true } | null> {
      const pageViews = viewIds.map((id) => views.get(id));
      if (pageViews.some((v) => !v)) return null;
      // Sprint 8: a caller that already resolved the session passes it (one lookup per page).
      const session = resolved === undefined ? await options.resolveSession(cookieHeader) : resolved;
      if (session) {
        if (!pageViews.every((v) => v?.public || session.userId)) return null;
        // Sprint 12 (SEC-S12): every mounted view's load policy (roles), before any load runs.
        for (const v of pageViews) if (v?.mayLoad && !(await v.mayLoad(session))) return { forbidden: true };
        return { session };
      }
      if (!pageViews.every((v) => v?.public) || !options.startSession) return null;
      // Sprint 11 (RT-2): anonymous sessions started per address are limited.
      if (address !== undefined) {
        const start = await sessionStarts.take(`n:${addressGroup(address)}`);
        if (!start.ok) return { limited: start.retryAfterMs };
      }
      const started = await options.startSession();
      return { session: started.session, setCookie: started.setCookie };
    },

    /**
     * The DynamicState of one view for a session, with a fresh viewToken (same checks as GET
     * /_luxel/view), and (Sprint 7) the fill data only the page shows.
     */
    async viewState(session: GatewaySession, viewId: string) {
      const view = views.get(viewId);
      if (!view || (!view.public && !session.userId) || (view.mayLoad && !(await view.mayLoad(session)))) throw new Error(`view ${viewId} is not available to this session`);
      const { stateVersion, zones, fill } = await view.load(session);
      const body = { vsa: PROTOCOL_VERSION, type: 'DynamicState' as const, viewId, stateVersion, viewToken: mint(session, viewId), zones };
      const checked = validateDynamicState(body);
      if (!checked.ok) throw new Error(`adapter ${viewId} produced an invalid DynamicState: ${JSON.stringify(checked.errors)}`);
      withinBounds(viewId, checked.value.zones);
      return Object.assign(checked.value, fill ? { fill } : {}) as typeof checked.value & { fill?: FillData };
    },

    /** Handles /_luxel/* and returns true; any other path returns false untouched. */
    handle(req: IncomingMessage, res: ServerResponse): boolean {
      const path = (req.url ?? '/').split('?')[0] ?? '/';
      if (!path.startsWith(PREFIX)) return false;
      const context = { reqId: randomUUID(), started: now(), path };
      const viewMatch = VIEW_PATH.exec(path);
      const work = viewMatch
        ? handleView(req, res, viewMatch[1] as string, context)
        : path === '/_luxel/event'
          ? handleEvent(req, res, context)
          : path === '/_luxel/logout'
            ? handleLogout(req, res, context)
            : Promise.resolve(error(res, 404, 'NOT_FOUND', 'No encontrado.', 'none', context));
      work.catch((failure: unknown) => {
        log('error', 'luxel.failure', { reqId: context.reqId, path, error: failure instanceof Error ? failure.message : String(failure) });
        if (!res.headersSent) {
          sendDynamic(res, 500, Buffer.from(encodeErrorResponse({ code: 'INTERNAL', message: 'Error interno.', recovery: 'retry', retryAfterMs: 1000 })), 'application/json; charset=utf-8', API_HEADERS);
        } else {
          res.end();
        }
      });
      return true;
    },
  };
}

/**
 * Fetch Metadata (Sprint 7, SEC-S7), in addition to Origin and CSRF. When a browser sends these
 * headers, an event must come from a same-origin script (`Sec-Fetch-Site: same-origin`, mode
 * `cors` or `same-origin`, destination `empty`), and so must a state read. A request without them
 * (a non-browser client, an old browser) is left to the Origin and CSRF checks.
 */
export function fetchMetadataAllows(req: IncomingMessage, event: boolean): boolean {
  const site = req.headers['sec-fetch-site'];
  const mode = req.headers['sec-fetch-mode'];
  const dest = req.headers['sec-fetch-dest'];
  if (site !== undefined && site !== 'same-origin') return false;
  if (mode !== undefined && mode !== 'cors' && mode !== 'same-origin') return false;
  if (dest !== undefined && dest !== 'empty') return false;
  // A state read may also be a same-origin preload (`Sec-Fetch-Mode: cors`, destination empty).
  return event || site === undefined || site === 'same-origin';
}

/**
 * Sprint 12.3 (C15): the proof of origin of a sign-out form (`<Logout>`), which carries no token: the
 * browser's own account of the request, every part required.
 *   - `Sec-Fetch-Site: same-origin`, present: the form is in a page of this origin. A page of another
 *     site, of a sibling subdomain (`same-site`), a sandboxed frame or a `data:` document cannot make
 *     a browser send it, and a script cannot set it. A browser that sends no Fetch Metadata cannot use
 *     the form (as with a static view's form, ADR-049); nothing falls back to a weaker check.
 *   - `Sec-Fetch-Mode: navigate` and `Sec-Fetch-Dest: document`: a form's top-level navigation.
 *   - `Origin`, present: this origin, or `null`. A browser writes `null` in a navigation that leaves a
 *     page with `Referrer-Policy: no-referrer`, which every page of luxel-host has; any other origin
 *     is refused, whatever the rest says.
 * The body is never read (the form has no field). The session cookie is `SameSite=Strict` besides: a cross-site navigation does not carry it.
 */
export function logoutFormAllowed(req: IncomingMessage): boolean {
  if (req.headers['sec-fetch-site'] !== 'same-origin' || req.headers['sec-fetch-mode'] !== 'navigate' || req.headers['sec-fetch-dest'] !== 'document') return false;
  return req.headers.origin === 'null' || isSameOrigin(req);
}

function constantTimeEqual(a: string, b: string): boolean {
  const left = Buffer.from(a);
  const right = Buffer.from(b);
  if (left.length !== right.length) return false;
  let diff = 0;
  for (let i = 0; i < left.length; i += 1) diff |= (left[i] as number) ^ (right[i] as number);
  return diff === 0;
}
