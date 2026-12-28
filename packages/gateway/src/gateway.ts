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
//   → the session re-checked, when the host asks for it (Sprint 13.5: gateway identity) → adapter (policy and object scope, input kinds, idempotency, resource versions, business
//   rules; one transaction for a write).
//
// Context binding (Sprint 7, Step 5): every event names its view in clear and carries the view
// token, whose MAC binds the view, the session and the BUILD of the view (the hash of its manifest,
// which covers the manifest version and the hashed URL of its compiled template). The gateway
// decodes event, field and row indices against the manifest of that build only: an index out of
// range, a token of another template or of another version is refused. Item and row keys are
// re-checked by the framework against the session's scope (object authorization).
import { createHash, randomBytes } from 'node:crypto';
import { type IncomingMessage, type ServerResponse, validateHeaderValue } from 'node:http';
import type { DynamicState, EventRequest, TextValue, WireView } from '@luxel-framework/protocol';
import { checkTargetDispatches, isGatewaySignOutPath } from '@luxel-framework/check';
import {
  hasLoadAgain,
  LOAD_EVENT,
  type StaticManifest as LoadManifest,
  checkEventAnswer,
  decodeEventRequest,
  type ErrorCode,
  encodeErrorResponse,
  encodeEventResponse,
  errorRecoveryProblem,
  type PayloadValue,
  PROTOCOL_VERSION,
  parseJson,
  plainTextProblem,
  protocolCompatible,
  type Recovery,
  readRequestHead,
  type RequestHead,
  type Result,
  type SourceOp,
  LIMITS,
  type StaticManifest,
  TOKEN,
  validateDynamicState,
  type ZoneState,
} from '@luxel-framework/protocol';
import { answerMatchesState, checksSubjectWrites, countsInsertsItself, inputTextProblem, isResponseRefused, ownEventValue, rowsHeld, screenServedMessage, snapshotEventArray, snapshotEventData, stateWithinBounds, stepsOfOps, stepsWithinBounds, withoutEventId } from '@luxel-framework/server';
import { admitParts, type LatePart, mayBePending, type PartLimits, partLimits, pendingOp, snapshotLate, trackParts, type TrackedPart } from './parts.js';
import { createSessionOpener, type SessionOpen } from './session-open.js';
import { newSessionId, SESSION_COOKIE, type SessionPrincipal } from './session-store.js';
import {
  API_HEADERS,
  addCredential,
  addSessionCookieCredential,
  addressGroup,
  clientAddressGroup as addressKey,
  createMemoryReplayGuard,
  createRateLimiter,
  DEFAULT_LIMITER_KEYS,
  EVENT_REFRESH_ENVELOPE,
  holdsProtected,
  isSameOrigin,
  jsonLogger,
  type Logger,
  markRoute,
  normalizeText,
  protectCookies,
  protectSession,
  requestScope,
  type RateLimiter,
  type RateLimitOptions,
  type RateLimitResult,
  type ReplayGuard,
  readBody,
  responseHoldsRequestSecret,
  sendDynamic,
  sendJson,
  type TextNormalization,
  withRequest,
} from './support.js';
import { credentialShaped, failureFields, methodOf, newRequestId, safeLogger } from './log.js';
import { CONTAINED_TEXT, type Contained, type ContainmentSnapshot, containedBy } from './containment.js';
import { timing } from './timing.js';
import { mintFormToken, mintViewToken, sessionBinding, type ViewKey, verifyFormToken, verifyViewToken } from './view-token.js';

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
  displayName?: string;
  /**
   * Sprint 13.5 (ADR-065, `identity.mode: "gateway-jwt"`): the verified token of THIS request, set by the identity
   * gate (not enumerable). Absent without a valid token. Never kept in the session store, never logged.
   */
  readonly identity?: RequestIdentity;
}

/**
 * Sprint 13.5 (ADR-065): what a handler reads about the gateway's identity for the request it serves: the token's
 * subject, its `email` claim when it is a string, the raw token as the gateway forwarded it (so the app can call its
 * own backends with it) and every verified claim (`locale`, `groups`… are given, never enforced by Luxel). It comes
 * from the token of each request, so it is always the token the gateway forwards now (a renewed one included), and
 * it is never stored. The app must never put the token in a zone, a page, a URL or a log.
 */
export interface RequestIdentity {
  readonly subject: string;
  readonly email?: string;
  readonly token: string;
  readonly claims: Readonly<Record<string, unknown>>;
}

/**
 * Resolves the Cookie header to a live session (anonymous or authenticated), or null. Sprint 8: it
 * may answer with a promise (sessions in PostgreSQL, for several nodes; ADR-035). Sprint 13.5: the
 * request is passed too (luxel-host under `identity.mode: "gateway-jwt"` answers the session its
 * identity gate resolved for that request; ADR-065). A resolver that needs only the cookie ignores it.
 */
export type SessionResolver = (cookieHeader: string | undefined, req?: IncomingMessage) => GatewaySession | null | Promise<GatewaySession | null>;

/** Starts an anonymous session for a public view; returns it with its Set-Cookie value (or a promise of it). */
/**
 * `options.id` (S1k, ADR-065 §16): the id the new session must have (luxel-host's starter honours it).
 * `options.pendingUntil` (ADR-065 §24, M-OPEN): the session is opened provisional, ending by itself at that time.
 * `options.clockMarginMs`: the host's clock margin, for the store's unused mark (`OpenOptions.clockMarginMs`).
 * `options.sealed` (B3, ADR-065 §26): the session is opened sealed (`OpenOptions.sealed`); given with `unsealSession`.
 */
export type SessionStarter = (options?: { id?: string; pendingUntil?: number; clockMarginMs?: number; sealed?: boolean }) => { session: GatewaySession; setCookie: string } | Promise<{ session: GatewaySession; setCookie: string }>;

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
  /** ADR-073: the most time a pending value of the view's load may take when this event's answer needs it (LUXEL_PARTS_TOTAL_MS). */
  withinMs?: number;
  /**
   * Sprint 13.5 (S1 review round 2): present when the host binds sessions to a gateway's token. Whether
   * the session is still open; an adapter asks it last before the app's handler, inside its transaction,
   * and refuses with UNAUTHENTICATED when it is not (the adapters of @luxel-framework/server do; a
   * hand-written adapter that does not ask leaves a window between the gateway's recheck and its handler).
   */
  sessionLive?: (tx?: unknown, options?: { readOnly?: boolean }) => Promise<boolean>;
  /** Refuses invalid or protected answers by throwing or returning true. Ask inside the transaction, before committing. */
  screen?: (result: ViewEventResult) => boolean;
  /**
   * 0.3.0 (ADR-072), reads only: aborts when the response of this event has ended, however it ended (sent whole,
   * the client left, a part refused, a limit passed). An adapter gives it to the handler (`ctx.signal`).
   */
  signal?: AbortSignal;
  /**
   * S1 review round 4: the host gives no sign-in (gateway identity). An adapter refuses a handler's sign-in
   * inside its transaction, so nothing the handler wrote is committed.
   */
  noSignIn?: true;
}

/**
 * The event an adapter receives. Sprint 12 (LUXEL-E055 at run time): for a read there is no event id,
 * and reading one throws a clear error (`'eventId' in event` is false); a hand-written adapter that
 * forwards ids to another service must make one for reads.
 */
/**
 * S1 review round 5: a session store's or key set's error may quote a value (an id, a backend's answer): the
 * error that goes on (and is logged) says only what failed.
 */
async function fixedFailure<T>(work: () => Promise<T>, message: string): Promise<T> {
  try {
    return await work();
  } catch {
    throw new Error(message);
  }
}

/** Give adapters a separate request session from the one used to rotate or end it. */
function adapterSession(session: GatewaySession): GatewaySession {
  const { roles, identity } = session;
  return Object.defineProperty({ ...session, ...(roles === undefined ? {} : { roles: [...roles] }) }, 'identity', { value: identity, enumerable: false });
}

const cookieName = (name: string): string => name.trim().toLowerCase().replace(/^__(?:host-http|host|secure|http)-/, '');

function answerPrincipal(value: unknown): SessionPrincipal {
  const userId = ownEventValue(value, 'userId');
  const displayName = ownEventValue(value, 'displayName');
  const identityKey = ownEventValue(value, 'identityKey');
  const roles = ownEventValue(value, 'roles');
  if (typeof userId !== 'string' || !userId || (displayName !== undefined && typeof displayName !== 'string') || (identityKey !== undefined && typeof identityKey !== 'string')) {
    throw new Error('invalid sign-in principal');
  }
  const roleList = roles === undefined ? undefined : snapshotEventArray(roles, 4096, (role) => {
    if (typeof role !== 'string') throw new Error('invalid sign-in role');
    return role;
  });
  // Keep the callback's ordinary record shape, with absent fields shadowing inherited properties.
  return Object.defineProperties({ userId }, {
    roles: { value: roleList, enumerable: roleList !== undefined },
    displayName: { value: displayName, enumerable: displayName !== undefined },
    identityKey: { value: identityKey, enumerable: identityKey !== undefined },
  });
}

function ownAnswer(result: ViewEventResult, reservedCookies: ReadonlySet<string>, noSignIn: boolean, isStatic: boolean): ViewEventResult {
  const own = (key: string) => ownEventValue(result, key);
  const ok = own('ok');
  const stateVersion = own('stateVersion');
  if (ok === false) {
    return {
      __proto__: null,
      ok, stateVersion,
      code: own('code'),
      message: snapshotEventData(own('message')),
      recovery: own('recovery'),
    } as ViewEventResult;
  }
  const signIn = own('signIn') ?? undefined;
  const logout = own('endSession');
  const endSession = logout === false ? undefined : logout;
  if (signIn !== undefined && noSignIn) throw new Error('this event cannot sign in');
  if (endSession !== undefined && (endSession !== true || isStatic || signIn !== undefined)) {
    throw new Error('invalid end-session action');
  }
  const replayed = own('replayed');
  const navigate = own('navigate');
  if (ok !== true || typeof stateVersion !== 'number' || !Number.isSafeInteger(stateVersion) || stateVersion < 0 ||
      typeof replayed !== 'boolean' || (navigate !== undefined && typeof navigate !== 'string')) {
    throw new Error('invalid event answer');
  }
  const cookies = own('setCookies');
  const setCookies = cookies === undefined ? undefined : snapshotEventArray(cookies, 256, (cookie) => {
    if (typeof cookie !== 'string') throw new Error('invalid event cookie');
    validateHeaderValue('Set-Cookie', cookie);
    const equals = cookie.indexOf('=');
    const name = cookie.slice(0, equals).trim();
    if (equals <= 0 || !/^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/.test(name)) throw new Error('invalid event cookie name');
    if (noSignIn) {
      // Screen the first name and any additional cookie names in a folded header.
      for (const [, candidate] of cookie.matchAll(/(?:^|,)\s*([!#$%&'*+.^_`|~0-9A-Za-z-]+)\s*=/g)) {
        if (candidate && reservedCookies.has(cookieName(candidate))) throw new Error('an adapter cannot set the framework session cookie');
      }
    }
    return cookie;
  });
  const ops = snapshotEventData(own('ops'));
  if (!Array.isArray(ops) || ops.length > LIMITS.maxOps) throw new Error('invalid event operations');
  for (const op of ops) {
    const kind = ownEventValue(op, 'op');
    if (kind !== 'set' && kind !== 'clear' && kind !== 'item' && kind !== 'insert' && kind !== 'remove' && kind !== 'move') {
      throw new Error('invalid event operation');
    }
  }
  const late = snapshotLate(own('late'));
  if (late && (signIn !== undefined || endSession !== undefined || setCookies?.length || replayed)) throw new Error('invalid event answer: late parts with a session action, a cookie or a replay');
  return {
    __proto__: null,
    ok, stateVersion, replayed, navigate, setCookies, ops: ops as SourceOp[],
    late,
    endSession,
    signIn: signIn === undefined ? undefined : answerPrincipal(signIn),
  } as ViewEventResult;
}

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
      /** Application cookies. Only routes that allow sign-in may set the framework session cookie. */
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
      /**
       * 0.3.0 (ADR-072), reads only: the late parts of the answer. Each names the zones it will fill and gives a
       * promise of their `set` ops. The gateway marks those zones pending in the first line and sends each part as
       * one more answer of the same response when it settles, after checking it like any answer. Not with a
       * sign-in, an end of session, cookies or a replay.
       */
      late?: LatePart[];
    }
  | { ok: false; code: ErrorCode; message: TextValue; recovery: Recovery; stateVersion?: number };

/** Sprint 7: what only the filled page shows (e.g. the options every row select lists). */
export type FillData = Record<string, { options: { key: string; text: string }[] }>;

/** ADR-073: what the gateway tells a load about its pending values (the limits are ADR-072 decision 8's). */
export interface LoadOptions {
  hold?: boolean;
  max?: number;
  withinMs?: number;
  /** Aborts when the answer this load is for is no longer wanted (the client left): the load's `ctx.signal`. */
  signal?: AbortSignal;
}

export interface ViewAdapter {
  viewId: string;
  /** A public view accepts anonymous sessions (e.g. login). Default: authenticated only. */
  public?: boolean;
  /**
   * ADR-073: `options.hold` asks for the state of a document: a pending value of the load is not started, its
   * zones come empty and `pending` lists them (one list per pending value). Without it the state is whole. An
   * adapter that knows no pending value ignores the options.
   */
  load(session: GatewaySession, options?: LoadOptions): Promise<{ stateVersion: number; zones: Record<string, ZoneState>; fill?: FillData; pending?: string[][] }>;
  handleEvent(session: GatewaySession, event: ViewEvent): Promise<ViewEventResult>;
  /** Sprint 12 (SEC-S12): whether this session may load the view (its load policy); asked before every load. */
  mayLoad?(session: GatewaySession): boolean | Promise<boolean>;
  /**
   * S1o (ADR-065 §20): this adapter asks `event.sessionLive()` inside the transaction that commits the event's
   * effects, as its last step before the commit, and refuses (UNAUTHENTICATED, nothing committed) when it answers
   * false. Under `identity.mode: "gateway-jwt"` luxel-host refuses to start with a hand-written adapter that does not
   * declare it. The gateway refuses (500) an accepted answer of a declaring adapter that never asked. (The adapters
   * of @luxel-framework/server always ask.)
   */
  checksSessionInTransaction?: true;
  /** Checked writes declared by a hand-written adapter. Such adapters are refused at registration. */
  subjectWrites?: readonly string[];
}

export interface GatewayOptions {
  views: readonly ViewAdapter[];
  /** Checked event names from trusted server metadata, indexed by the compiled view or alias. */
  subjectWrites?: (viewId: string) => { scopeView: string; events: readonly string[] } | undefined;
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
  /**
   * Sprint 9 (logout): ends a session in the store and returns the Set-Cookie that clears it. `req`: the request that
   * ends its own session (a sign-out, an event that signs out); luxel-host under gateway identity then takes the
   * identity gate's bounded close (`GatewayIdentity.end`). S1-A: under the identity hooks a rejection is the request's
   * refusal (the generic 503, through the request's refusal writer: with `clearingCookie`), never a 500.
   */
  endSession?: (session: GatewaySession, req?: IncomingMessage) => Promise<string>;
  /**
   * S1-A (the owner's boundary, set 7, item 5): the cookie that clears the session cookie when a close this request
   * asked of the store was not acknowledged after its retries (the request failed closed and the session may still
   * be in the store); undefined otherwise (luxel-host: the identity gate's `clearing`). Every identity refusal this
   * gateway writes (`refuseNow`: a sign-out's, an event's, a view's, the response gate's) and every refusal of the
   * sign-out route carries it.
   */
  clearingCookie?: (req: IncomingMessage) => string | undefined;
  /**
   * Sprint 13.5 (S1 review round 1, ADR-065): checks the session an event acts with once more, after
   * its body was read and right before its handler runs (the session was resolved when the headers
   * arrived; reading the body can take long). luxel-host under `identity.mode: "gateway-jwt"` passes
   * its identity gate's re-check (the token still valid, the session still held and bound to it).
   */
  recheckSession?: (req: IncomingMessage, session: GatewaySession) => Promise<{ ok: true } | { ok: false; status: 401 | 503; setCookie?: string }>;
  /**
   * Sprint 13.5 (S1 review round 2): given to the adapter as `ViewEvent.sessionLive`. `provisional` (S1u): set by
   * the response gate alone, for the session opened for this very request (no other reader of the store resolves a
   * session before it is confirmed). B3: `timeoutMs`, with `provisional` only: the remaining delivery time of the
   * gate's final read (the store bounds a call that waits by it; the gate stops waiting at the cutoff regardless).
   */
  sessionLive?: (req: IncomingMessage, session: GatewaySession | null, tx?: unknown, options?: { readOnly?: boolean; provisional?: boolean; timeoutMs?: number }) => Promise<boolean>;
  /**
   * S1r (ADR-065 §23): whether the request carried a gateway token. Such a request gets the credential-only check
   * (`sessionLive(req, null)` and `sessionsFrozen`) before every write even without a Luxel session (a sessionless static
   * form, a redirect, a static view's state). A request that carried none is judged by its session alone.
   */
  credentialCarried?: (req: IncomingMessage) => boolean;
  /** S1 review round 4: given to the adapter as `ViewEvent.noSignIn`. */
  noSignIn?: boolean;
  /** Compiled views whose events cannot sign in, including configured surface contracts. */
  noSignInViews?: readonly string[];
  /** Custom name used by the session resolver and store, if configured. Reserved alongside Luxel's default. */
  sessionCookie?: string;
  /**
   * S1 review round 6: while true (a key set outage under gateway identity), no session is ended: a sign-out
   * answers the generic 503, and so does an event's sign-out (its answer is stored: a retry ends it).
   */
  sessionsFrozen?: () => boolean;
  /**
   * Sprint 13.5 (S1 + A8, ADR-065 §15): true when this request already took its address's token (`a:` or the load
   * bucket) before the identity gate opened a session for it, so the cookieless pre-take is not made twice.
   */
  addressPrepaid?: (req: IncomingMessage) => boolean;
  /**
   * S1k/S1l (ADR-065 §16-§17): true for a request with identity headers and no verified token. It gets no session of
   * any kind and is refused on every effectful path: no visitor session is opened, no static form runs (and its
   * single-use token is not spent).
   */
  unverifiedIdentity?: (req: IncomingMessage) => boolean;
  /**
   * S1m (ADR-065 §18): undoes a visitor open whose answer may have been lost: ends the session if it landed and keeps
   * its id from ever being opened later (the store's `abandon`). luxel-host gives it under gateway-jwt; without it
   * `endSession` is used.
   */
  abandonSession?: (session: GatewaySession) => Promise<unknown>;
  /**
   * ADR-065 §24 (M-OPEN): confirms a session opened for a request (the store's `confirm`): true when the session is
   * live after it, false when it is gone; a rejection (or any other answer) is an outcome that is not known. With
   * the identity hooks every open (the gate's, a visitor's) is provisional: it ends by itself at its deadline
   * unless this is called. S1u: it is called, and awaited, BEFORE anything of the response that delivers the
   * session's cookie is written; the request is checked once more after it. Required, with `abandonSession` or
   * `endSession`, before a visitor session is opened.
   */
  confirmSession?: (session: GatewaySession) => Promise<boolean>;
  /**
   * 0.2.0-beta.1 (B3, ADR-065 §26): unseals a session opened for a request (the store's `unseal`): true when it is
   * an ordinary session after it, false when the store knows it unsealed nothing; a rejection is an outcome that is
   * not known. With it every open is SEALED: confirmed or not, no other reader is given the session until this is
   * called, and it ends by itself at its deadline. The response gate calls it once, after the last store read of
   * the response that delivers the session's cookie and before its head; never for a request it refuses.
   */
  unsealSession?: (session: GatewaySession, options: { timeoutMs: number }) => Promise<boolean>;
  /**
   * ADR-065 §24 (M-OPEN): how long a session opened for a request lives without that confirmation (default 30 s),
   * how far the clocks that judge the deadline may differ (default 5 s), and (S1u) how long the held response waits
   * for the confirmation to settle before the request is refused and the session ended (default 5 s).
   */
  openDelivery?: { lifetimeMs?: number; marginMs?: number; confirmWaitMs?: number };
  /**
   * ADR-065 §24 (M-CRED): the host's one credential check for a request, synchronous (luxel-host: the identity
   * gate's `credential`). `unavailable` answers the generic 503 and `invalid` the generic 401. It is asked before the
   * store is read for the request's session, after it, and once more immediately before the response is written,
   * with nothing awaited in between. Without it, `sessionsFrozen` alone is asked there.
   */
  credentialNow?: (req: IncomingMessage) => 'holds' | 'unavailable' | 'invalid';
  /**
   * ADR-065 §24 (M-END, M-EPOCH): the revocation counter of a session's user (luxel-host: the session store's
   * `revocationEpoch`; null for a visitor). A request that ends its own session reads it right before the end and
   * once more before its answer: a change means the user was revoked meanwhile, and the answer is the refusal with
   * the clearing cookie only (the session is gone either way; what the handler produced is not sent).
   */
  revocationMark?: (session: GatewaySession) => Promise<number | string | null>;
  /**
   * ADR-065 §24 (M-GATE): whether a request passed the host's identity gate. Given (luxel-host), only those requests
   * get the response gate on this gateway's routes; a request the host answers without reading a session (refused
   * from its route and headers alone) is not asked anything. Without it, every request is gated.
   */
  identityGated?: (req: IncomingMessage) => boolean;
  /**
   * Sprint 12.3 (C15): where the answer to a sign-out form (`<Logout>`) redirects: a path of this
   * origin in the grammar of `logoutRedirectTarget` (anything else throws), fixed when the gateway is
   * created (luxel-host: the build's `logout`). Without it the
   * sign-out route accepts no form, as before. Needs `endSession`.
   */
  logoutRedirect?: string;
  /**
   * Sprint 12.6 E5 (item 19): the gateway's own sign-out path (luxel-host: `identity.signOutPath`, gateway-jwt only).
   * When given, the answer to a sign-out form goes there instead of `logoutRedirect`, after the session ended here:
   * under gateway identity the real sign-out is the gateway's. One absolute path of this origin in the grammar of
   * `isGatewaySignOutPath` (anything else throws). The form is still accepted only with `logoutRedirect`.
   */
  gatewaySignOut?: string;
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
  /** 0.3.0 (ADR-072 decision 8): the limits of a read's answer in parts. Defaults: 8 parts, 10 s each, 12 s in all, on. */
  parts?: { [K in keyof PartLimits]?: PartLimits[K] | undefined };
  /** Spends each form token once. Default in memory (one node); several nodes need a shared one. */
  replayGuard?: ReplayGuard;
  /**
   * The login rate limit of static views: one bucket per client address and one per account (the
   * `identity` input). Default in memory, 10 attempts then one every 6 s; several nodes need a
   * shared one.
   */
  publicRateLimiter?: RateLimiter;
  logger?: Logger;
  /**
   * ADR-075 (graded containment): the snapshot of the entries this node applies, read from memory (no store read on
   * the request path). luxel-host passes its control poll's snapshot. Absent: nothing is contained.
   */
  containment?: () => ContainmentSnapshot;
  now?: () => number;
}

const PREFIX = '/_luxel/';
/** S1s (ADR-065 §24): the framework's security headers a replacement 503 keeps (CSP covers Trusted Types). */
const SECURITY_HEADERS = new Set(['content-security-policy', 'content-security-policy-report-only', 'cross-origin-opener-policy', 'cross-origin-resource-policy', 'cross-origin-embedder-policy', 'permissions-policy', 'referrer-policy', 'strict-transport-security', 'x-content-type-options', 'x-frame-options', 'reporting-endpoints']);
/** ADR-065 §24 (M-GATE): the headers that carry something of a session (its CSRF token). */
const SESSION_HEADERS = new Set(['x-luxel-csrf']);
/**
 * The largest event body read when `maxEventBytes` is not given (luxel-host gives none).
 */
export const DEFAULT_MAX_EVENT_BYTES = 16 * 1024;
/**
 * Sprint 10 (ADR-046): what a static view's load and handlers see when the request has no session.
 * No id, no user, no CSRF token: nothing to fix, steal or store.
 */
export const STATIC_SESSION: GatewaySession = Object.freeze({ id: '', userId: null, csrfToken: '' });
const shortHash = (label: string, value: string) => createHash('sha256').update(`${label}:${value}`).digest('base64url').slice(0, 22);
const VIEW_PATH = /^\/_luxel\/view\/([a-z][a-z0-9-]{0,62})$/;
/** Check the text that will be sent and keep the original arguments in the credential screen. */
function screenRefusalText(message: TextValue, texts?: readonly string[], onTextReplaced?: () => void): { wire: TextValue; said: string } | null {
  if (typeof message === 'string') return plainTextProblem(message, 512) ? null : { wire: message, said: message };
  const { wire, composed } = screenServedMessage(texts, message, onTextReplaced);
  if (!composed.ok || plainTextProblem(composed.value, 512)) return null;
  return { wire, said: `${message.slice(1).join('\n')}\n${composed.value}` };
}
/** The recoveries of the protocol (VSA-0001 §7): a refusal names one of these, nothing else. */
const RECOVERIES: readonly unknown[] = ['none', 'retry', 'refresh', 'full-sync'];
/** The longest wait a refusal may name: the protocol's bound (an hour; the runtime's decoder refuses a longer one). */
export const MAX_RETRY_AFTER_MS = 3_600_000;
/** The grammar of an error code on the wire (protocol: the runtime's decoder accepts nothing else). */
const CODE_GRAMMAR = /^[A-Z_]{1,32}$/;
/** Cover fix NB1: a wait a refusal may carry: an integer number of milliseconds from 0 to an hour. */
export const boundedWait = (value: unknown): value is number => Number.isSafeInteger(value) && (value as number) >= 0 && (value as number) <= MAX_RETRY_AFTER_MS;
interface CheckedRefusal {
  code: ErrorCode;
  message: TextValue;
  recovery: Recovery;
  stateVersion?: number;
  retryAfterMs?: number;
}
const REFUSAL_STATUS = {
  STATE_CONFLICT: 409, STALE_VIEW: 409, INSUFFICIENT_FUNDS: 422, IDEMPOTENCY_MISMATCH: 409,
  VALIDATION: 400, FORBIDDEN: 403, UNAUTHENTICATED: 401, NOT_FOUND: 404,
} as const;

function refusalStatus(code: unknown): number {
  return typeof code === 'string' && Object.hasOwn(REFUSAL_STATUS, code) ? REFUSAL_STATUS[code as keyof typeof REFUSAL_STATUS] : 400;
}

/**
 * Cover fix NB1: a refusal rebuilt from checked primitives, the only record an error envelope is serialized from: a
 * code of the protocol's closed grammar (the protocol's codes, or an app's code of 1-32 capitals and underscores: no
 * digit, no lowercase, never a credential-shaped run), a recovery of the protocol's closed set, a state version and a wait that are bounded integers, and the
 * message as a primitive string or a fresh array of an index and primitive string arguments, each element read once
 * (an adapter's array, getter, proxy or toJSON is never serialized). Null: the refusal is malformed.
 */
function checkedRefusal(code: unknown, message: unknown, recovery: unknown, extras: { stateVersion?: unknown; retryAfterMs?: unknown }): CheckedRefusal | null {
  try {
    if (typeof code !== 'string' || !CODE_GRAMMAR.test(code) || !RECOVERIES.includes(recovery)) return null;
    const { stateVersion, retryAfterMs } = extras;
    if (stateVersion !== undefined && !(Number.isSafeInteger(stateVersion) && (stateVersion as number) >= 0)) return null;
    if (retryAfterMs !== undefined && !boundedWait(retryAfterMs)) return null;
    let text: TextValue;
    if (typeof message === 'string') text = message;
    else if (Array.isArray(message)) {
      // An index and at most ten arguments ({0}…{9}).
      const length: unknown = message.length;
      if (!Number.isSafeInteger(length) || (length as number) < 1 || (length as number) > 11) return null;
      const items: unknown[] = [];
      for (let i = 0; i < (length as number); i += 1) items.push(message[i]);
      const [index, ...args] = items;
      if (!Number.isSafeInteger(index) || (index as number) < 0 || !args.every((arg) => typeof arg === 'string')) return null;
      text = [index as number, ...(args as string[])];
    } else return null;
    return { code: code as ErrorCode, message: text, recovery: recovery as Recovery, ...(stateVersion === undefined ? {} : { stateVersion: stateVersion as number }), ...(retryAfterMs === undefined ? {} : { retryAfterMs }) };
  } catch {
    return null;
  }
}
const INTERNAL_ENVELOPE = encodeErrorResponse({ code: 'INTERNAL', message: 'Error interno.', recovery: 'retry', retryAfterMs: 1000 });
const INVALID_EVENT_ENVELOPE = encodeErrorResponse({ code: 'INTERNAL', message: 'Error interno.', recovery: 'none' });
// ADR-072: the terminal refusals of a later line whose session no longer holds (decision 7).
const UNAUTHENTICATED_ENVELOPE = encodeErrorResponse({ code: 'UNAUTHENTICATED', message: 'Sesión no válida.', recovery: 'none' });
// ADR-075 decision 13: the line that ends an answer in parts whose view or event was contained meanwhile.
const CONTAINED_ENVELOPE = encodeErrorResponse({ code: 'CONTAINED', message: CONTAINED_TEXT, recovery: 'retry' });
const RETRY_EVENT_ENVELOPE = encodeErrorResponse({ code: 'INTERNAL', message: 'Error interno.', recovery: 'retry', retryAfterMs: 1000 });
const eventCookieHeaders = (cookies: string[] = []): Record<string, string[]> => cookies.length ? { 'Set-Cookie': cookies } : {};

function encodeAnswer(result: Extract<ViewEventResult, { ok: true }>, manifest: { addresses?: readonly string[] }, viewToken?: string): string {
  return encodeEventResponse({
    stateVersion: result.stateVersion,
    ops: result.ops,
    replayed: result.replayed,
    ...(result.navigate === undefined ? {} : { navigate: result.navigate }),
    ...(viewToken === undefined ? {} : { viewToken }),
  }, manifest.addresses);
}

const checkAnswer = (manifest: StaticManifest, answer: string, eventId = '') =>
  checkEventAnswer(wireView(manifest), JSON.parse(answer), eventId);

function refusalHoldsSecret(message: TextValue, said: string): boolean {
  const sent = JSON.stringify(message);
  return holdsProtected(sent) || holdsProtected(said) || credentialShaped(sent) || credentialShaped(said);
}

class InvalidEventAnswer extends Error {
  readonly invalidEventOutput = true;
}

function checkedViewState(body: DynamicState): DynamicState {
  const checked = validateDynamicState(body);
  if (checked.ok) return checked.value;
  const failure = new Error(`adapter ${body.viewId} produced an invalid DynamicState: ${JSON.stringify(checked.errors)}`);
  if (checked.errors.some(({ path }) => /^\$\.zones\.[a-z][a-z0-9-]*\.items\[\d+\]\.key$/.test(path))) {
    throw Object.assign(failure, { code: 'LUXEL-E071' });
  }
  throw failure;
}

/** The server adapter or gateway can refuse event output without exposing its contents. */
function eventFailureFlag(failure: unknown, key: 'mayHaveWritten' | 'invalidEventOutput'): boolean {
  try {
    return failure !== null && typeof failure === 'object' && Object.getOwnPropertyDescriptor(failure, key)?.value === true;
  } catch {
    return false;
  }
}

/** A sign-in's new session cookie is protected for the rest of the request. */
async function signIn(sign: NonNullable<GatewayOptions['signIn']>, previous: GatewaySession | null, principal: SessionPrincipal): Promise<string> {
  const setCookie = await sign(previous, principal);
  protectCookies(setCookie.split(';')[0]);
  return setCookie;
}
const gatewayRoute = (path: string): string => (VIEW_PATH.test(path) ? '/_luxel/view/:viewId' : path === '/_luxel/event' || path === '/_luxel/logout' ? path : 'unmatched');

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
  // Sprint 12.6 E5: so does the gateway's sign-out path.
  if (options.gatewaySignOut !== undefined && !isGatewaySignOutPath(options.gatewaySignOut)) throw new Error('createGateway: "gatewaySignOut" must be one absolute path of this origin (no scheme, host, query, fragment, encoding, empty or dot segment, nor a path under /_luxel/)');
  const noSignIn = options.noSignIn === true;
  const noSignInViews = new Set(options.noSignInViews);
  const reservedCookies = new Set([cookieName(SESSION_COOKIE)]);
  if (options.sessionCookie !== undefined) reservedCookies.add(cookieName(options.sessionCookie));
  const requireCheckedWrites = (adapter: ViewAdapter, contractView = adapter.viewId, manifest?: StaticManifest) => {
    const declarations = [options.subjectWrites?.(contractView)];
    if (contractView !== adapter.viewId) declarations.push(options.subjectWrites?.(adapter.viewId));
    if (adapter.subjectWrites?.length || declarations.some((decl) => decl?.events.length && !checksSubjectWrites(adapter, decl.scopeView, decl.events))) {
      throw new Error(`view "${adapter.viewId}": subject writes require the framework adapter`);
    }
    if (manifest) {
      const policies = Object.fromEntries(declarations.flatMap((decl) => (decl?.events ?? []).map((event) => [event, { target: 'subject' }])));
      const [problem] = checkTargetDispatches(adapter.viewId, { file: '<surface>', line: 1, column: 1 }, manifest, '', policies);
      if (problem) throw new Error(`${problem.code}: ${problem.message}`);
    }
  };
  const views = new Map(options.views.map((view) => {
    requireCheckedWrites(view);
    return [view.viewId, view];
  }));
  /** Views registered at run time (dynamic surfaces, ADR-017) and their manifests. */
  const dynamic = new Map<string, { manifest: StaticManifest; contractView?: string }>();
  const manifestOf = (viewId: string) => dynamic.get(viewId)?.manifest ?? options.manifests(viewId);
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
  const maxBytes = options.maxEventBytes ?? DEFAULT_MAX_EVENT_BYTES;
  // Sprint 13.5 (A8, review): the default memory limiters keep at most DEFAULT_LIMITER_KEYS buckets.
  const bounded = (limits: RateLimitOptions): RateLimitOptions => ({ maxKeys: DEFAULT_LIMITER_KEYS, ...limits });
  const limiter: RateLimiter = options.rateLimiter ?? createRateLimiter(bounded(options.rateLimit ?? { capacity: 30, refillPerSecond: 10 }));
  const loadLimiter: RateLimiter = options.loadRateLimiter ?? createRateLimiter(bounded(options.rateLimit ?? { capacity: 30, refillPerSecond: 10 }));
  // Allowlist logging (ADR-065): every line, through any logger, carries allowlisted fields only.
  const log: Logger = safeLogger(options.logger ?? jsonLogger);
  // Decision (a): every session id resolved or opened is protected (no error envelope holds it or its store key).
  const protectActiveSession = (session: GatewaySession | null): void => {
    if (!session) return;
    protectSession(session.id);
    addCredential(session.id, []);
  };
  const resolveSession = async (cookieHeader: string | undefined, req?: IncomingMessage): Promise<GatewaySession | null> => {
    const session = await options.resolveSession(cookieHeader, req);
    protectActiveSession(session);
    return session;
  };
  const startSession: SessionStarter | undefined = options.startSession
    ? async (startOptions) => {
        protectSession(startOptions?.id);
        const started = await (options.startSession as SessionStarter)(startOptions);
        protectActiveSession(started.session);
        return started;
      }
    : undefined;
  const now = options.now ?? Date.now;
  if (options.viewKeys.length === 0) throw new Error('at least one view key is required');

  const replay: ReplayGuard = options.replayGuard ?? createMemoryReplayGuard();
  const publicLimiter: RateLimiter = options.publicRateLimiter ?? createRateLimiter(bounded({ capacity: 10, refillPerSecond: 1 / 6 }));
  const formTtl = options.formTokenTtlMs ?? 120_000;
  const parts = partLimits(options.parts);
  /** ADR-073 decision 6: a whole load waits for its pending values within the limits of an answer in parts. */
  const wholeLoad: LoadOptions = Object.freeze({ max: parts.max, withinMs: parts.totalMs });
  /** A signal that aborts when the response closes, however it ended: the work behind a whole answer stops when its client left. */
  const closedSignal = (res: ServerResponse): AbortSignal => {
    const wanted = new AbortController();
    res.once('close', () => wanted.abort());
    return wanted.signal;
  };
  const anonymousLimiter: RateLimiter = options.anonymousRateLimiter ?? createRateLimiter(bounded({ capacity: 30, refillPerSecond: 1 }));
  const sessionStarts: RateLimiter = options.sessionStartLimiter ?? createRateLimiter(bounded({ capacity: 600, refillPerSecond: 10 }));
  /**
   * Sprint 13.5 (A8, SEC-ANON-LIMIT): the bucket of a request that has no session, before any answer:
   * its address's, on the event limiter, with the event path's key (`a:<address>`). One address shares
   * one budget for state loads, events, pages and every refusal of a dynamic path. No session id in it.
   * Answers 429 itself and gives false when the budget is spent.
   */
  const addressAllows = async (req: IncomingMessage, res: ServerResponse, context: Parameters<typeof respond>[3]): Promise<boolean> => {
    const bucket = await limiter.take(`a:${addressKey(req)}`);
    if (bucket.ok) return true;
    error(res, 429, 'RATE_LIMITED', 'Demasiadas solicitudes.', 'retry', context, { retryAfterMs: bucket.retryAfterMs }, { 'Retry-After': String(Math.ceil(bucket.retryAfterMs / 1000)) });
    return false;
  };
  /**
   * Review A8b: the session of an event or sign-out and the token of its bucket. A request without a
   * Cookie header carries no session cookie: the address's token is taken before the lookup, so an
   * address over its budget causes no session-store work. With a cookie, the lookup decides the bucket.
   */
  const sessionAndBucket = async (req: IncomingMessage): Promise<{ session: GatewaySession | null; bucket: RateLimitResult }> => {
    const cookieless = !req.headers.cookie;
    if (cookieless) {
      const first = await limiter.take(`a:${addressKey(req)}`);
      if (!first.ok) return { session: null, bucket: first };
    }
    const session = await resolveSession(req.headers.cookie, req);
    // ADR-065 §24 (M-GATE): the session this request acts with, for the check before its response.
    carry(req, session);
    if (!session && cookieless) return { session, bucket: { ok: true } };
    return { session, bucket: await limiter.take(session ? `s:${sessionBinding(session.id)}` : `a:${addressKey(req)}`) };
  };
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
    context: { reqId: string; started: number; route: string; session?: GatewaySession | null; eventId?: string; token?: string; code?: string; texts?: readonly string[]; eventAnswer?: true; contained?: Contained },
    extra: Record<string, string | string[]> = {},
  ): void {
    sendJson(res, status, body, { ...API_HEADERS, ...extra });
    log(status >= 500 ? 'error' : status >= 400 ? 'warn' : 'info', 'luxel.request', { reqId: context.reqId, route: context.route, status, ms: now() - context.started, code: context.code });
  }

  function error(
    res: ServerResponse,
    status: number,
    code: ErrorCode,
    message: TextValue,
    recovery: Recovery,
    context: Parameters<typeof respond>[3],
    extras: { stateVersion?: number; retryAfterMs?: number } = {},
    headersExtra: Record<string, string | string[]> = {},
  ): void {
    // Cover fix NB1: the envelope is serialized from a fresh record of checked primitives (checkedRefusal), and the
    // checks below run on exactly the message data that is serialized (its JSON) and on the text it composes; the code,
    // recovery and numbers are of closed grammars and are not checked as text.
    const record = checkedRefusal(code, message, recovery, extras);
    if (record && errorRecoveryProblem(record.code, record.recovery, record.retryAfterMs !== undefined)) throw new Error(`gateway: illegal recovery ${record.recovery} for ${record.code}`);
    // Decision (a): a refusal's own data (its text, or its arguments and the message they compose; its version) that is
    // malformed, holds a protected value of this request or looks like one of any request is replaced by the generic
    // 500, which keeps the framework's clearing cookie. Its code and recovery are enums of closed sets.
    const text = record && screenRefusalText(record.message, context.texts, () => {
      log('warn', 'luxel.text.replaced', { code: 'LUXEL-W005', reqId: context.reqId });
    });
    if (record === null || text === null || refusalHoldsSecret(record.message, text.said)) {
      log('error', 'luxel.response.refused', { reason: 'protected-value', where: 'body', reqId: context.reqId, route: context.route, code: record?.code, ...(context.eventAnswer ? { committed: 'possible' } : {}) });
      const cookie = headersExtra['Set-Cookie'];
      sendDynamic(res, 500, Buffer.from(context.eventAnswer ? EVENT_REFRESH_ENVELOPE : INTERNAL_ENVELOPE), 'application/json; charset=utf-8', cookie ? { ...API_HEADERS, 'Set-Cookie': cookie } : API_HEADERS);
      log('error', 'luxel.request', { reqId: context.reqId, route: context.route, status: 500, ms: now() - context.started, code: 'INTERNAL' });
      return;
    }
    sendDynamic(res, status, Buffer.from(encodeErrorResponse({ ...record, message: text.wire })), 'application/json; charset=utf-8', { ...API_HEADERS, ...headersExtra }, {}, context.eventAnswer);
    // ADR-075 decision 18: a contained request is this line with its fixed reason and the entry id; never a target.
    log(status >= 500 ? 'error' : 'warn', 'luxel.request', { reqId: context.reqId, route: context.route, status, ms: now() - context.started, code: record.code, ...(context.contained ? { reason: context.contained.reason, entry: context.contained.entry } : {}) });
  }

  /**
   * ADR-075 decisions 11 to 13: the one question every contained path asks, answered from the node's snapshot.
   * `event` undefined: a state load or a part. A write is an event the signed manifest does not declare `read: true`.
   */
  const containment = options.containment;
  function contained(viewId: string, contractView: string | undefined, event?: string, manifest?: StaticManifest): Contained | null {
    if (!containment) return null;
    const write = event !== undefined && !manifest?.events.some((declared) => declared.event === event && declared.read === true);
    return containedBy(containment(), viewId, contractView, event, write);
  }
  /** The refusal a person receives (decision 17): 403, `CONTAINED`, recovery `retry`, the fixed text, no Retry-After. */
  const refuseContained = (res: ServerResponse, context: Parameters<typeof respond>[3], why: Contained): void => error(res, 403, 'CONTAINED', CONTAINED_TEXT, 'retry', { ...context, contained: why });

  async function handleView(req: IncomingMessage, res: ServerResponse, viewId: string, context: Parameters<typeof respond>[3]) {
    // Sprint 13.5 (A8): refused before any session is read (another method, a cross-site read): the
    // address's bucket first, as for any request without a session.
    if (req.method !== 'GET' || !fetchMetadataAllows(req, false)) {
      if (!(await addressAllows(req, res, context))) return;
      if (req.method !== 'GET') return error(res, 405, 'VALIDATION', 'Método no permitido.', 'none', context, {}, { Allow: 'GET' });
      // Sprint 7: the state of a view is read by the runtime of its own page only.
      return error(res, 403, 'FORBIDDEN', 'Origen no permitido.', 'none', context);
    }
    const view = views.get(viewId);
    if (view && isStatic(viewId)) {
      // Sprint 10 (ADR-046): a static view's state is the same for everyone; the answer carries a
      // fresh, single-use form token and opens no session (no cookie is read or set).
      if (!(await addressAllows(req, res, context))) return;
      // ADR-075 decision 13: a contained view's state is refused before its load.
      const off = contained(viewId, undefined);
      if (off) return refuseContained(res, context, off);
      const { stateVersion, zones } = await view.load(STATIC_SESSION);
      const body = { vsa: PROTOCOL_VERSION, type: 'DynamicState', viewId, stateVersion, viewToken: mintForm(viewId), zones };
      const checked = validateDynamicState(body);
      if (!checked.ok) throw new Error(`adapter ${viewId} produced an invalid DynamicState: ${JSON.stringify(checked.errors)}`);
      withinBounds(viewId, checked.value.zones);
      return respond(res, 200, body, context);
    }
    // Review A8b: no Cookie header (no session cookie): the address's token before the lookup.
    const cookieless = !req.headers.cookie;
    // S1 + A8 (ADR-065 §15): under gateway-jwt the identity gate may have taken this token already, before the
    // session it opened (addressPrepaid): it is not taken twice.
    if (cookieless && !options.addressPrepaid?.(req) && !(await addressAllows(req, res, context))) return;
    let session = await resolveSession(req.headers.cookie, req);
    // Sprint 13.5 (A8, SEC-ANON-LIMIT): no session (none, expired, invalid): the address's bucket before
    // the 401, or before an anonymous session is started (which has a limit of its own too).
    if (!session && !cookieless && !(await addressAllows(req, res, context))) return;
    const extra: Record<string, string> = {};
    if (view?.public && !session && options.startSession) {
      // ADR-075 decision 13: no visitor session is opened for a contained view (a public view: nothing is told that
      // its page does not already tell).
      const off = contained(viewId, undefined);
      if (off) return refuseContained(res, context, off);
      // Sprint 11 (RT-2): anonymous sessions are not free to create in bulk.
      const start = await sessionStarts.take(`n:${addressKey(req)}`);
      if (!start.ok) return error(res, 429, 'RATE_LIMITED', 'Demasiadas solicitudes.', 'retry', context, { retryAfterMs: start.retryAfterMs }, { 'Retry-After': String(Math.ceil(start.retryAfterMs / 1000)) });
      const opened = await openVisitor(req, res);
      if (!opened.ok) return refuseNow(res, context, opened.status);
      session = opened.session;
      if (opened.open) {
        // ADR-065 §24: the open is on the request's ledger; the response gate delivers its cookie or closes it.
        // S1q (finding 6): the client left while the visitor session was being opened: closed (awaited), nothing sent.
        if (responseGone(res)) return void (await opened.open.close('closed'));
      } else extra['Set-Cookie'] = opened.setCookie;
    }
    if (!session) return error(res, 401, 'UNAUTHENTICATED', 'Sesión no válida.', 'none', context);
    carry(req, session);
    // Sprint 12 (red team RT-6): a state load takes a token of the session's load bucket. Sprint 13.5
    // (A8): before the 401 of an anonymous session on a view that is not public, too.
    const load = await loadLimiter.take(`l:s:${sessionBinding(session.id)}`);
    if (!load.ok) return error(res, 429, 'RATE_LIMITED', 'Demasiadas solicitudes.', 'retry', { ...context, session }, { retryAfterMs: load.retryAfterMs }, { 'Retry-After': String(Math.ceil(load.retryAfterMs / 1000)) });
    // S1o (ADR-065 §20): a session opened for this request is asked again after every awaited call until its cookie
    // leaves (a no-op for any other session).
    if (!(await held(req, res, { ...context, session }))) return;
    if (!view?.public && !session.userId) return error(res, 401, 'UNAUTHENTICATED', 'Sesión no válida.', 'none', { ...context, session });
    const known = view ?? (options.resolveView && (await options.resolveView(viewId, session)) ? views.get(viewId) : undefined);
    if (!known || !(await usable(viewId, session))) return error(res, 404, 'NOT_FOUND', 'Vista no encontrada.', 'none', { ...context, session });
    if (!(await held(req, res, { ...context, session }))) return;
    // Sprint 12 (SEC-S12): the view's load policy (roles), before its load runs.
    if (known.mayLoad && !(await known.mayLoad(session))) return error(res, 403, 'FORBIDDEN', 'Vista no permitida.', 'none', { ...context, session });
    if (!(await held(req, res, { ...context, session }))) return;
    // ADR-075 decision 13: a `view` entry refuses the state before the load, after every check that refuses today
    // (a caller without a valid session, or one the view refuses, gets today's answer). A surface: its contract too.
    const off = contained(viewId, dynamic.get(viewId)?.contractView);
    if (off) return refuseContained(res, { ...context, session }, off);
    // ADR-073 decision 6: a state read is always whole (it replaces every zone of the page).
    const { stateVersion, zones } = await known.load(session, { ...wholeLoad, signal: closedSignal(res) });
    const body: DynamicState = { vsa: PROTOCOL_VERSION, type: 'DynamicState', viewId, stateVersion, viewToken: mint(session, viewId), zones };
    withinBounds(viewId, checkedViewState(body).zones);
    // The CSRF token travels in a header of this same-origin, no-store response, so no
    // public resource (boot page, manifest) ever has to carry it. Sprint 8 (SEC-CACHE, S8-1): the
    // answer varies by session, like a filled page: `Vary: Cookie`, so a shared cache that ignores
    // Cache-Control but honours Vary still never serves one session's state to another.
    // ADR-065 §24 (M-GATE): the response gate checks this answer before it leaves and, for a session opened for this
    // request, adds its cookie to it.
    respond(res, 200, body, { ...context, session }, { ...extra, 'X-Luxel-CSRF': session.csrfToken, Vary: 'Cookie' });
  }

  /** Sprint 13.5 (S1 review): the refusal of an event whose session did not pass `recheckSession`. */
  function refuseRecheck(res: ServerResponse, outcome: { status: 401 | 503; setCookie?: string }, context: Parameters<typeof respond>[3]) {
    // An identity refusal (the session it names may have been ended by the re-check): written past the gate's check.
    const g = guards.get(res.req);
    if (g) g.refusing = true;
    // S1-A (set 7, item 5): the clearing cookie of a close this request could not get acknowledged, if the re-check
    // gave none itself.
    const setCookie = outcome.setCookie ?? options.clearingCookie?.(res.req);
    const cookie = setCookie ? { 'Set-Cookie': setCookie } : {};
    if (outcome.status === 503) return error(res, 503, 'INTERNAL', 'Service unavailable.', 'retry', context, { retryAfterMs: 5000 }, { 'Retry-After': '5', ...cookie });
    return error(res, 401, 'UNAUTHENTICATED', 'Sesión no válida.', 'none', context, {}, cookie);
  }

  async function handleEvent(req: IncomingMessage, res: ServerResponse, context: Parameters<typeof respond>[3]) {
    // Sprint 13.5 (A8, review): a request refused by its method or its URL reads no session (no store
    // work): the address's bucket, then the refusal.
    if (req.method !== 'POST' || (req.url ?? '').includes('?')) {
      req.resume();
      if (!(await addressAllows(req, res, context))) return;
      if (req.method !== 'POST') return error(res, 405, 'VALIDATION', 'Método no permitido.', 'none', context, {}, { Allow: 'POST' });
      // Sprint 9 (SEC-S9): an event has no query string. Whatever a URL carries (a token put there by
      // mistake or by an attacker) is refused, not read: URLs end up in logs, history and Referer.
      return error(res, 400, 'VALIDATION', 'Mensaje inválido (URL).', 'none', context);
    }
    // Sprint 9: the key never carries the session id (a shared limiter keeps keys in a table).
    const { session, bucket } = await sessionAndBucket(req);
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
    const surface = dynamic.get(head.value.viewId);
    const manifest = surface?.manifest ?? options.manifests(head.value.viewId);
    if (!view || !manifest || !(await usable(head.value.viewId, session))) return error(res, 404, 'NOT_FOUND', 'Vista no encontrada.', 'none', { ...context, session });
    // 0.8 (Sprint 9, ADR-042): the view token is a request header, never the body or the URL.
    // 0.8.1 (Sprint 10, ADR-046): its name is `Avt`; the 0.8.0 name is refused (checked above).
    const decoded = decodeEventInput(head.value, manifest, req.headers['avt'], surface?.contractView);
    if (!decoded.ok) {
      // 0.6.0: the input is read against the manifest of the build that is running, so a page of an older build whose
      // view changed was told VALIDATION (recovery "none") and never learnt that it is stale. A request whose view
      // token does not verify gets the answer it would get with well-formed input (the two checks below, in their
      // order), never one about its input. A request with no token, or with one the wire refuses, is answered as
      // before and its token is not looked at; one whose token verifies is answered as before too.
      const token = req.headers['avt'];
      if (typeof token === 'string' && TOKEN.test(token)) {
        const stale = verifyViewToken(options.viewKeys, token, { viewId: head.value.viewId, buildId: buildOf(head.value.viewId), sessionBinding: sessionBinding(session.id), now: now() });
        if (!stale.ok) {
          const refused = { ...context, session, token };
          if (!view.public && !session.userId) return error(res, 401, 'UNAUTHENTICATED', 'Sesión no válida.', 'none', refused);
          return stale.reason === 'expired'
            ? error(res, 401, 'TOKEN_EXPIRED', 'La vista caducó. Vuelve a cargarla.', 'refresh', refused)
            : error(res, 403, 'TOKEN_INVALID', 'Token de vista inválido.', 'refresh', refused);
        }
      }
      return error(res, 400, 'VALIDATION', `Mensaje inválido (${decoded.errors[0]?.path ?? '$'}).`, 'none', { ...context, session });
    }
    const message = decoded.value;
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
    // Sprint 13.5 (S1 review): the session again, now that the body is read, right before the handler.
    if (options.recheckSession) {
      const recheck = options.recheckSession;
      const again = await fixedFailure(() => recheck(req, session), 'the session recheck failed');
      if (!again.ok) return refuseRecheck(res, again, ctx);
    }
    // ADR-073 decision 7: "the load again" is allowed exactly when the view's load is. The adapters of
    // @luxel-framework/server ask this themselves; asked here too, so no other adapter can answer it for a session
    // its load refuses.
    if (message.event === LOAD_EVENT && view.mayLoad && !(await view.mayLoad(session))) return error(res, 403, 'FORBIDDEN', 'Vista no permitida.', 'none', ctx);
    // ADR-075 decision 11: containment, after every check that refuses today and before the adapter is called (so
    // before the event id is claimed: a refused write stored nothing and runs once after release, decision 14).
    const off = contained(message.viewId, surface?.contractView, message.event, manifest);
    if (off) return refuseContained(res, ctx, off);
    const forbidden = noSignIn || surface !== undefined || noSignInViews.has(message.viewId);
    const { event, readAnswer } = liveEvent(adapterEvent(message, throttled), req, session, manifest, forbidden);
    Object.defineProperty(event, 'withinMs', { value: parts.totalMs, enumerable: false });
    // ADR-072: a read learns when its answer is no longer wanted (the response ended, however it ended).
    if (!message.eventId) {
      const wanted = new AbortController();
      Object.defineProperty(event, 'signal', { value: wanted.signal, enumerable: false });
      res.once('close', () => wanted.abort());
    }
    let result = readAnswer(await view.handleEvent(adapterSession(session), event));
    askedAsDeclared(view, event, result);
    if (!result.ok) {
      // Sprint 7: the framework's authorization refusals keep their HTTP meaning.
      const status = refusalStatus(result.code);
      return error(res, status, result.code, result.message, result.recovery, { ...ctx, texts: manifest.texts ?? [], eventAnswer: true }, result.stateVersion === undefined ? {} : { stateVersion: result.stateVersion });
    }
    const { signIn: principal, endSession: ends } = result;
    // ADR-072: the late parts of a read's answer. Their time starts at `trackParts`. A write never has any.
    let pendingParts: { tracked: TrackedPart[]; stop: () => void } | undefined;
    if (result.late) {
      const kinds = new Map(manifest.zones.map((zone) => [zone.zoneId, zone.kind]));
      const touched = new Set(result.ops.map((op) => op.zoneId));
      const zones = result.late.flatMap((part) => part.zones);
      if (message.eventId || result.late.length > parts.max || zones.some((zoneId) => !mayBePending(kinds.get(zoneId) ?? '') || touched.has(zoneId))) {
        throw new Error(`adapter ${message.viewId} produced invalid late parts (a read only; at most ${parts.max}; a text, an amount or a collection of the view, each once, and not also in the answer)`);
      }
      // One whole answer instead (decisions 8 and 12): the transport is off, or this response delivers the session
      // opened for its request (held whole by the gate until the store confirmed it: never in parts).
      let whole = !parts.stream || isHeld(req);
      // Admission (0.3.1): one token per pending value from the session's parts bucket (`p:`, never the `s:` bucket
      // that admits requests), or the answer is whole. It runs before the values' time starts, bounded by
      // `totalMs`; a value that rejects meanwhile is consumed here and read again by `trackParts`.
      if (!whole) {
        for (const part of result.late) part.ops.then(undefined, () => {});
        if ((await withinTotal(admitParts(limiter, `p:${sessionBinding(session.id)}`, result.late.length), parts.totalMs)) !== true) {
          whole = true;
          log('warn', 'luxel.parts', { reqId: ctx.reqId, reason: 'part-whole', parts: result.late.length });
        }
      }
      pendingParts = trackParts(result.late, parts.partMs);
      if (whole) {
        const waited = pendingParts;
        pendingParts = undefined;
        const all = await withinTotal(Promise.all(waited.tracked.map((part) => part.settled)), parts.totalMs).finally(waited.stop);
        const failed = all === 'late' ? 'limit' : all.flatMap(({ outcome }) => (outcome.ok ? [] : [outcome.why]))[0];
        if (all === 'late' || failed) throw new Error(`adapter ${message.viewId}: a pending value did not settle (${failed})`);
        result = { ...result, ops: [...result.ops, ...all.flatMap(({ outcome }) => (outcome.ok ? outcome.ops : []))] };
      } else result = { ...result, ops: [...result.ops, ...zones.map((zoneId) => pendingOp(zoneId, kinds.get(zoneId) as string))] };
    }
    // Sprint 12.3 (C14): the same bound on the answer's ops, for every adapter (a hand-written one too).
    // An insert into a list the answer did not give whole is counted on the view's state after the
    // event: an adapter the factory built did it inside the handler's transaction (`countsInsertsItself`,
    // a registry private to @luxel-framework/server: no adapter object can claim it); for any
    // other adapter the gateway loads the state here, after the adapter returned (what it wrote stays).
    // A list the event carried as its rows input is counted exactly, without a load.
    const pending = stepsWithinBounds(manifest, stepsOfOps(result.ops), { held: rowsHeld(manifest, message.event, message.payload) });
    if (pending.size && !countsInsertsItself(view)) answerMatchesState(manifest, pending, (await view.load(adapterSession(session))).zones);
    // Encoding resolves every zone to its address and fails on a zone the view does not have;
    // the result is decoded and checked like the runtime does before it is sent.
    // Re-issued only in the last third of its lifetime: otherwise the client keeps its token.
    const answer = encodeAnswer(result, manifest, verified.expiresAt - now() < ttl / 3 ? mint(session, message.viewId) : undefined);
    const self = checkAnswer(manifest, answer, message.eventId);
    if (!self.ok) throw new Error(`adapter ${message.viewId} produced an invalid answer: ${JSON.stringify(self.errors)}`);
    // S1o (ADR-065 §20): the adapter's cookies are app-supplied (examined for the request's credential before they
    // leave); the framework's own (a sign-in, a sign-out) are not.
    const appHeaders = eventCookieHeaders(result.setCookies);
    const payload = Buffer.from(answer);
    const cookies: string[] = [];
    // The send-time screen can refuse a replay or a hand-written adapter's answer. Avoid opening a session for it.
    if (principal && !responseHoldsRequestSecret(payload, appHeaders)) {
      if (!options.signIn) throw new Error(`adapter ${message.viewId}: signIn needs a session store`);
      cookies.push(await signIn(options.signIn, session, principal));
    }
    if (ends === true) {
      if (!options.endSession) throw new Error(`adapter ${message.viewId}: endSession needs a session store`);
      // S1 review round 9: as for the sign-out route, the request's credential right before the session ends.
      if (!(await mayEnd(req, res, ctx, session))) return;
      const cleared = await endOwn(req, res, ctx, session);
      if (cleared === null) return;
      cookies.push(cleared);
      // S1q (finding 1): the session was ended by this request, so what the response gate asks is the request's
      // credential; if that fails, the answer is the refusal carrying ONLY the clearing cookie.
      endedOwn(req, [cleared]);
    }
    if (pendingParts) return sendParts(req, res, ctx, session, manifest, result.stateVersion, answer, pendingParts, () => contained(message.viewId, surface?.contractView, message.event, manifest));
    sendDynamic(res, 200, payload, 'application/json; charset=utf-8', { ...API_HEADERS, ...eventCookieHeaders(cookies) }, appHeaders, true);
    log('info', 'luxel.request', { reqId: ctx.reqId, route: ctx.route, status: 200, ms: now() - ctx.started });
  }

  /** `work`, or 'late' after `ms`. Never rejects for the limit; the timer does not keep the process alive. */
  function withinTotal<T>(work: Promise<T>, ms: number): Promise<T | 'late'> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<'late'>((resolve) => {
      timer = setTimeout(() => resolve('late'), ms);
      timer.unref?.();
    });
    return Promise.race([work, late]).finally(() => clearTimeout(timer));
  }

  /**
   * ADR-072 (VSA 0.9.1): one response, one answer per line. `first` is the ordinary answer, already checked like
   * any answer; each later line is the answer of one part, written when it settles.
   *
   * Every later line, before it is written (decisions 6, 12, 13):
   *  1. its ops are the closed set a part may hold (`settledOps`: one `set` per zone it named), within the bounds;
   *  2. it is encoded and passes the answer's self-check, like any answer;
   *  3. the credential scan, on the line and on the whole body sent so far with it (the response as one piece);
   *  4. the session: under gateway identity the gate's one check again (`decide`: key set, token, session in the
   *     store); in the other modes the session resolved again from the request's cookie;
   *  5. M-CRED once more, synchronously, in the turn of the write: nothing is awaited between it and the write.
   * A line that fails 1-3, a part that failed or passed its limit: the terminal refusal INTERNAL. A line refused by
   * 4-5: UNAUTHENTICATED, or INTERNAL with recovery `retry` for an outage. Nothing follows a terminal refusal.
   * After the head, the framework opens, confirms and ends no session: the read in step 4 is its only store call.
   */
  async function sendParts(
    req: IncomingMessage,
    res: ServerResponse,
    ctx: Parameters<typeof respond>[3] & { eventId?: string },
    session: GatewaySession,
    manifest: StaticManifest,
    stateVersion: number,
    first: string,
    pendingParts: { tracked: TrackedPart[]; stop: () => void },
    containedNow: () => Contained | null,
  ): Promise<void> {
    const started = now();
    const waiting = [...pendingParts.tracked];
    const count = waiting.length;
    let sent = 0;
    let firstMs = 0;
    let end: 'complete' | 'failed' | 'limit' | 'refused' | 'session' | 'head-refused' | 'client-left' | 'failure' = 'complete';
    try {
      // The first line is the ordinary answer: the same final screen as any answer (a hit is the refusal, whole).
      if (responseHoldsRequestSecret(first)) {
        end = 'refused';
        return void sendDynamic(res, 200, Buffer.from(first), 'application/json; charset=utf-8', API_HEADERS, {}, true);
      }
      res.writeHead(200, { ...API_HEADERS, 'Content-Type': 'application/x-ndjson; charset=utf-8', 'X-Luxel-Parts': String(count), 'X-Accel-Buffering': 'no' });
      res.write(`${first}\n`);
      // Gateway identity: the head and the first line are held by the response gate until its one check passed.
      // Replaced by the refusal, or its client gone: no line is ever written.
      if (!(await (guards.get(req)?.settled ?? Promise.resolve(true)))) {
        end = 'head-refused';
        return;
      }
      firstMs = now() - started;
      let body = `${first}\n`;
      const closed = new Promise<'closed'>((resolve) => res.once('close', () => resolve('closed')));
      const total = withinTotal(new Promise<never>(() => {}), parts.totalMs);
      while (waiting.length) {
        const next = await Promise.race([...waiting.map((part) => part.settled), closed, total]);
        if (next === 'closed' || responseGone(res)) {
          end = 'client-left';
          return;
        }
        let line: string | undefined;
        let refusal = INVALID_EVENT_ENVELOPE;
        if (next === 'late') end = 'limit';
        else {
          waiting.splice(waiting.indexOf(next.part), 1);
          if (!next.outcome.ok) end = next.outcome.why;
          else {
            try {
              stepsWithinBounds(manifest, stepsOfOps(next.outcome.ops), { held: new Map() });
              const frame = encodeAnswer({ ok: true, stateVersion, ops: next.outcome.ops, replayed: false }, manifest);
              if (checkAnswer(manifest, frame, undefined).ok && !responseHoldsRequestSecret(`${body}${frame}`)) line = frame;
              else end = 'refused';
            } catch {
              end = 'refused';
            }
          }
        }
        if (line !== undefined) {
          // The session check is inside the limits too (review finding 4): a store read that hangs does not hold
          // the response past `totalMs`, nor after its client left. Its late outcome is consumed, never unhandled.
          const allowed = await Promise.race([partAllowed(req, session).catch((): 'unavailable' => 'unavailable'), closed, total]);
          if (allowed === 'closed' || responseGone(res)) {
            end = 'client-left';
            return;
          }
          if (allowed === 'late') {
            line = undefined;
            end = 'limit';
          } else {
            // M-CRED, synchronous, in the turn of the write: nothing is awaited from here to the write.
            const verdict = allowed === 'ok' ? credentialNow(req) : allowed;
            if (verdict !== 'holds') {
              line = undefined;
              end = 'session';
              refusal = verdict === 'unavailable' ? RETRY_EVENT_ENVELOPE : UNAUTHENTICATED_ENVELOPE;
            }
          }
        }
        // ADR-075 decision 13: containment is asked again before each part. A `view` or `event` entry applied meanwhile
        // stops the remaining parts with the existing `part-refused` ending (a part answers a read: `read-only` and
        // the stale ceiling do not touch it).
        const off = line === undefined ? null : containedNow();
        if (off) {
          end = 'refused';
          log('warn', 'luxel.request', { reqId: ctx.reqId, route: ctx.route, status: 200, ms: now() - ctx.started, code: 'CONTAINED', reason: off.reason, entry: off.entry });
          res.write(`${CONTAINED_ENVELOPE}\n`);
          return void res.end();
        }
        if (line === undefined) {
          if (end !== 'session') log('error', 'luxel.response.refused', { reason: 'part', reqId: ctx.reqId, route: ctx.route });
          res.write(`${refusal}\n`);
          return void res.end();
        }
        res.write(`${line}\n`);
        body += `${line}\n`;
        sent += 1;
      }
      res.end();
      log('info', 'luxel.request', { reqId: ctx.reqId, route: ctx.route, status: 200, ms: now() - ctx.started });
    } catch (failure) {
      // Nothing of a failure here may leave as a success: the connection is cut (the client sees a short body).
      end = 'failure';
      log('error', 'luxel.failure', { reason: 'parts', reqId: ctx.reqId, ...failureFields(failure) });
      res.destroy();
    } finally {
      pendingParts.stop();
      log(end === 'complete' ? 'info' : 'warn', 'luxel.parts', { reqId: ctx.reqId, reason: `part-${end}`, parts: count, sent, firstMs, lastMs: now() - started });
    }
  }

  /**
   * ADR-072 decisions 12 and 13: whether a later line may still leave for this request's session. Gateway
   * identity: the gate's one check (key set, the request's token, the session read in the store). Any other mode:
   * the session resolved again from the request's cookie must be the same session of the same user with the same
   * roles. (Under gateway identity the gate's check does not compare roles: ADR-072, known limit.)
   */
  async function partAllowed(req: IncomingMessage, session: GatewaySession): Promise<'ok' | 'invalid' | 'unavailable'> {
    const gate = await decide(req);
    if (!gate.ok) return gate.status === 503 ? 'unavailable' : 'invalid';
    if (gated) return 'ok';
    try {
      const again = await options.resolveSession(req.headers.cookie, req);
      // The same session of the same user with the same roles: a part is not sent to a session whose roles changed.
      return again && again.id === session.id && again.userId === session.userId && JSON.stringify(again.roles ?? []) === JSON.stringify(session.roles ?? []) ? 'ok' : 'invalid';
    } catch {
      log('error', 'luxel.session.check', { reason: 'check-failed' });
      return 'unavailable';
    }
  }

  /**
   * Sprint 10 (ADR-046): an event of a static public view (a login form), sent without a session.
   * In place of the session and its CSRF token: the request must come from a same-origin script of
   * a browser (Origin AND Fetch Metadata, both required here), carry the `Avt` header (a custom
   * header: a cross-origin page needs a preflight, never granted) holding a form token this gateway
   * issued for this form and build less than `formTokenTtlMs` ago, never used before (the replay
   * guard spends it), within the login rate limit per address and per account.
   */
  /** Sprint 13.5 (S1 review round 2): the event, with `sessionLive` for the adapter when the host gives one. */
  // S1 review round 4: a static form's event (no session) is asked too: the key set must be usable and its
  // token, if any, valid.
  /** S1o (ADR-065 §20): the events whose adapter asked `sessionLive`. */
  const asked = new WeakSet<ViewEvent>();
  const liveEvent = (event: ViewEvent, req: IncomingMessage, session: GatewaySession, manifest: StaticManifest, forbidden: boolean, isStatic = false) => {
    const id = Object.hasOwn(event, 'eventId') ? event.eventId : undefined;
    const snapshots = new WeakMap<ViewEventResult, ViewEventResult>();
    const readAnswer = (source: ViewEventResult): ViewEventResult => {
      const saved = snapshots.get(source);
      if (saved) return saved;
      const result = ownAnswer(source, reservedCookies, forbidden, isStatic);
      snapshots.set(source, result);
      return result;
    };
    Object.defineProperty(event, 'screen', {
      value: (source: ViewEventResult) => {
        let result: ViewEventResult;
        try {
          result = readAnswer(source);
        } catch {
          throw new InvalidEventAnswer('the event answer was invalid');
        }
        if (result.ok) {
          const answer = encodeAnswer(result, manifest);
          if (!checkAnswer(manifest, answer, id).ok) throw new InvalidEventAnswer('the event answer was invalid');
          return responseHoldsRequestSecret(answer, eventCookieHeaders(result.setCookies));
        }
        const record = checkedRefusal(result.code, result.message, result.recovery, { stateVersion: result.stateVersion });
        if (!record || errorRecoveryProblem(record.code, record.recovery, false)) throw new InvalidEventAnswer('the event refusal was invalid');
        const text = screenRefusalText(record.message, manifest.texts);
        if (text === null) throw new InvalidEventAnswer('the event refusal message was invalid');
        return refusalHoldsSecret(record.message, text.said);
      },
      enumerable: false, // like the identity token: adapters read it, deep comparisons and logs do not see it
    });
    const live = options.sessionLive;
    if (live)
      Object.defineProperty(event, 'sessionLive', {
        // S1p (ADR-065 §21): `tx`, the event's transaction, lets the host check the session in it (a PostgreSQL
        // session store on the event store's database locks the session row: FOR SHARE). Recorded as asked only
        // when the answer was true.
        value: async (tx?: unknown, liveOptions?: { readOnly?: boolean }) => {
          const answer = await fixedFailure(() => live(req, session === STATIC_SESSION ? null : session, tx, liveOptions), 'the session check failed');
          if (answer) asked.add(event);
          return answer;
        },
        enumerable: true,
      });
    if (forbidden) Object.defineProperty(event, 'noSignIn', { value: true, enumerable: true });
    return { event, readAnswer };
  };
  /** S1o: an adapter that declares the in-transaction check and accepted an event without asking breaks its contract. */
  const askedAsDeclared = (view: ViewAdapter, event: ViewEvent, result: ViewEventResult) => {
    if (!result.ok || !view.checksSessionInTransaction || !options.sessionLive || asked.has(event)) return;
    log('error', 'luxel.adapter.contract', { reason: 'unchecked-session' });
    throw new Error(`adapter ${view.viewId}: declares checksSessionInTransaction but accepted an event without asking sessionLive`);
  };
  /** Sprint 11 (RT-7): a view registered at run time is usable only by the sessions the host allows. */
  const usable = async (viewId: string, session: GatewaySession) => !dynamic.has(viewId) || !options.mayUse || (await options.mayUse(viewId, session));
  const signInSpec = (viewId: string) => isStatic(viewId) ?? options.signInViews?.(viewId);
  /** Sprint 12 (RT-13): the event's text inputs, normalized as the view says (identity: NFKC by default). */
  /** RT3B-1: a surface's text policy is its contract view's (identity stays the event view's). */
  function inputNormalizer(viewId: string, contractView = viewId): (name: string, value: string) => string {
    const modes: Record<string, TextNormalization> = { ...options.normalizeInputs?.(contractView) };
    const identity = signInSpec(viewId)?.identity;
    if (identity && modes[identity] === undefined) modes[identity] = 'NFKC';
    return (name, value) => normalizeText(value, Object.hasOwn(modes, name) ? modes[name] ?? 'none' : 'none');
  }

  /** Apply the server's text policy to decoded events before either dispatch path can use their inputs. */
  function decodeEventInput(head: RequestHead, manifest: StaticManifest, token: unknown, contractView?: string): Result<EventRequest> {
    const decoded = decodeEventRequest(head, manifest, token);
    if (!decoded.ok) return decoded;
    const message = decoded.value;
    // Decoding verified the index and the type and order of every input. Check by position so a
    // repeated field name can't hide an earlier value when the decoder collects them by name.
    const event = manifest.events[head.body[2] as number];
    if (!event) throw new Error('decoded event has no declaration');
    const inputIndex = event.read ? 4 : 5;
    const inputs = head.body[inputIndex] as (string | string[][])[];
    const normalize = inputNormalizer(message.viewId, contractView);
    const invalid = (path: string, problem: string): Result<EventRequest> => ({ ok: false, errors: [{ path, message: problem }] });
    for (const [i, field] of event.fields.entries()) {
      const value = inputs[i] as string | string[][];
      const zone = manifest.zones.find((z) => z.zoneId === field.name);
      const path = `$[${inputIndex}][${i}]`;
      if (typeof value === 'string') {
        const maxLength = zone?.input?.maxLength;
        const rawProblem = inputTextProblem(value, maxLength);
        if (rawProblem) return invalid(path, rawProblem);
        const normalized = normalize(field.name, value);
        if (normalized !== value) {
          const problem = inputTextProblem(normalized, maxLength);
          if (problem) return invalid(path, problem);
        }
        message.payload[field.name] = normalized;
      } else {
        const columns = zone?.collection?.row?.inputs;
        for (const [r, row] of value.entries()) {
          for (const [c, cell] of row.slice(1).entries()) {
            const problem = inputTextProblem(cell, columns?.[c]?.maxLength);
            if (problem) return invalid(`${path}[${r}][${c + 1}]`, problem);
          }
        }
        message.payload[field.name] = value;
      }
    }
    // The wire decoder's item-key grammar already excludes markup and bounds parameters to 32 characters.
    return decoded;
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
  async function handleStaticEvent(req: IncomingMessage, res: ServerResponse, context: Parameters<typeof respond>[3], head: RequestHead, spec: { identity?: string; accountLimit?: 'refuse' | 'delay' | 'handler' }, cookieSession: GatewaySession | null) {
    // Sprint 11 (ADR-049): a browser that sends no Fetch Metadata (before Chrome/Edge 76/79, Firefox 90,
    // Safari 16.4) cannot use a static form; it is told so (the same 403, a message that says why).
    if (req.headers['sec-fetch-site'] === undefined) return error(res, 403, 'FORBIDDEN', 'Este formulario necesita un navegador actual (Fetch Metadata). Actualízalo o usa otro navegador.', 'none', context);
    if (req.headers['sec-fetch-site'] !== 'same-origin' || !isSameOrigin(req)) return error(res, 403, 'FORBIDDEN', 'Origen no permitido.', 'none', context);
    if (!protocolCompatible(PROTOCOL_VERSION, head.vsa)) return error(res, 400, 'INCOMPATIBLE', `Versión de protocolo ${head.vsa} no soportada (gateway ${PROTOCOL_VERSION}).`, 'full-sync', context);
    if (req.headers['x-luxel-view'] !== undefined) return error(res, 400, 'INCOMPATIBLE', 'Cabecera de contexto obsoleta. Vuelve a cargar la página.', 'full-sync', context);
    // S1l (ADR-065 §17): identity headers without a verified token: refused before anything is counted or spent (the
    // address and account limits, the form's single-use token), so nothing of the form has any effect.
    if (options.unverifiedIdentity?.(req)) return error(res, 401, 'UNAUTHENTICATED', 'Sesión no válida.', 'none', context);
    const view = views.get(head.viewId);
    const manifest = manifestOf(head.viewId);
    if (!view || !manifest) return error(res, 404, 'NOT_FOUND', 'Vista no encontrada.', 'none', context);
    const decoded = decodeEventInput(head, manifest, req.headers['avt']);
    if (!decoded.ok) {
      // 0.6.0: as in handleEvent. A form whose token does not verify (a page of an older build) gets the token's
      // answer, never one about its input; verifying spends nothing (the single-use claim is further down).
      const token = req.headers['avt'];
      if (typeof token === 'string' && TOKEN.test(token)) {
        const stale = verifyFormToken(options.viewKeys, token, { viewId: head.viewId, buildId: buildOf(head.viewId), now: now() });
        if (!stale.ok) {
          return stale.reason === 'expired'
            ? error(res, 401, 'TOKEN_EXPIRED', 'El formulario caducó. Vuelve a intentarlo.', 'refresh', context)
            : error(res, 403, 'TOKEN_INVALID', 'Token de formulario inválido.', 'refresh', context);
        }
      }
      return error(res, 400, 'VALIDATION', `Mensaje inválido (${decoded.errors[0]?.path ?? '$'}).`, 'none', context);
    }
    const message = decoded.value;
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
    // S1 review round 9: the identity again (the key set usable, the token if any) before the nonce is spent, so a
    // form refused on that check keeps its single-use token.
    if (options.sessionLive && !(await fixedFailure(() => (options.sessionLive as NonNullable<typeof options.sessionLive>)(req, cookieSession), 'the session check failed'))) {
      return refuseNow(res, ctx, options.sessionsFrozen?.() ? 503 : 401);
    }
    // ADR-075 decision 12: containment before the single-use claim, so a refused form does not spend its token.
    const off = contained(message.viewId, undefined, message.event, manifest);
    if (off) return refuseContained(res, ctx, off);
    // Single use: the nonce is spent now, whatever the handler answers.
    if (!(await replay.claim(shortHash('form', verified.nonce), verified.expiresAt))) return error(res, 403, 'TOKEN_INVALID', 'Token de formulario inválido.', 'refresh', ctx);
    // S1 review round 10 (the owner's boundary, ADR-065 §13): the identity again after the claim (the token may have
    // expired, or a key set refresh failed, while the claim was pending). A refusal here leaves the token spent: a
    // ReplayGuard can only claim (a shared one is the app's; a release would let a spent token be presented again),
    // so this fails closed. The next send of that token answers TOKEN_INVALID with recovery "refresh", which gives
    // the page a fresh form token. Nothing of the form has run.
    if (options.sessionLive && !(await fixedFailure(() => (options.sessionLive as NonNullable<typeof options.sessionLive>)(req, cookieSession), 'the session check failed'))) {
      return refuseNow(res, ctx, options.sessionsFrozen?.() ? 503 : 401);
    }

    // A session the request already carries (signed in, or anonymous from another page) is passed
    // so that signing in drops it; otherwise the handler sees no session at all.
    // Sprint 13.5 (S1 review): a session the request carries is checked again before the handler sees it.
    if (cookieSession && options.recheckSession) {
      const recheck = options.recheckSession;
      const again = await fixedFailure(() => recheck(req, cookieSession), 'the session recheck failed');
      if (!again.ok) return refuseRecheck(res, again, ctx);
    }
    const session = cookieSession ?? STATIC_SESSION;
    const forbidden = noSignIn || noSignInViews.has(message.viewId);
    const { event, readAnswer } = liveEvent(adapterEvent(message, throttled), req, session, manifest, forbidden, true);
    Object.defineProperty(event, 'withinMs', { value: parts.totalMs, enumerable: false });
    // ADR-072: a read of a static view has the signal too (its work stops when the response ended)...
    if (!message.eventId) {
      const wanted = new AbortController();
      Object.defineProperty(event, 'signal', { value: wanted.signal, enumerable: false });
      res.once('close', () => wanted.abort());
    }
    const result = readAnswer(await view.handleEvent(adapterSession(session), event));
    askedAsDeclared(view, event, result);
    // ...but its answer is never in parts (a static form holds no session to check before each part), and a pending
    // value is never dropped silently: the event fails closed, like a pending value in a write. The promises were
    // consumed when the answer was read (`snapshotLate`), so a later rejection is not unhandled.
    if (result.ok && result.late) throw new Error(`adapter ${message.viewId}: a pending value in an event of a static view (ADR-072: not supported)`);
    if (!result.ok) {
      const status = refusalStatus(result.code);
      return error(res, status, result.code, result.message, result.recovery, { ...ctx, texts: manifest.texts ?? [], eventAnswer: true }, result.stateVersion === undefined ? {} : { stateVersion: result.stateVersion });
    }
    // Sprint 12.3 (C14): the same bound on the answer's ops, for every adapter (a hand-written one too).
    // An insert into a list the answer did not give whole is counted on the view's state after the
    // event: an adapter the factory built did it inside the handler's transaction (`countsInsertsItself`,
    // a registry private to @luxel-framework/server: no adapter object can claim it); for any
    // other adapter the gateway loads the state here, after the adapter returned (what it wrote stays).
    // A list the event carried as its rows input is counted exactly, without a load.
    const pending = stepsWithinBounds(manifest, stepsOfOps(result.ops), { held: rowsHeld(manifest, message.event, message.payload) });
    if (pending.size && !countsInsertsItself(view)) answerMatchesState(manifest, pending, (await view.load(adapterSession(session))).zones);
    // No token is re-issued: the page asks for a new form token before its next send.
    const answer = encodeAnswer(result, manifest);
    const self = checkAnswer(manifest, answer, message.eventId);
    if (!self.ok) throw new Error(`adapter ${message.viewId} produced an invalid answer: ${JSON.stringify(self.errors)}`);
    const appHeaders = eventCookieHeaders(result.setCookies);
    const body = Buffer.from(answer);
    const cookies: string[] = [];
    const { signIn: principal } = result;
    if (principal && !responseHoldsRequestSecret(body, appHeaders)) {
      if (!options.signIn) throw new Error(`adapter ${message.viewId}: signIn needs a session store`);
      cookies.push(await signIn(options.signIn, cookieSession, principal));
    }
    sendDynamic(res, 200, body, 'application/json; charset=utf-8', { ...API_HEADERS, ...eventCookieHeaders(cookies) }, appHeaders, true);
    log('info', 'luxel.request', { reqId: ctx.reqId, route: ctx.route, status: 200, ms: now() - ctx.started });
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
  /*
   * ADR-065 §24 (M-GATE): the response gate. Under gateway identity (the identity hooks given) every request this
   * gateway or luxel-host serves past the identity gate has a GUARD on its response: the first write (a head, a
   * chunk, an end; Node's implicit head too) is held, the one check (`decide`) runs, and only then the response
   * leaves, in the same turn as the check's answer. A response the check refuses is replaced by the request's
   * identity refusal (the generic 401 or 503), which keeps the framework's security headers of the response it
   * replaces (M-REPLACE) and nothing else of it. No path calls the check for its own response: a path that exists
   * today and one added later are gated alike.
   *
   * The guard is also the request's LEDGER of the session opened for it (M-OPEN, `session-open.ts`). S1u: the
   * response that delivers that session (below 400, passed by the check) stays held, whole, while the store
   * confirms the session and the check runs once more; only then is the cookie added and the response written, head
   * and body together, for GET and HEAD alike. Any other response waits until the open is closed (acknowledged by
   * the store, or ended by its deadline).
   */
  const gated = Boolean(options.sessionLive || options.sessionsFrozen);
  const opener = createSessionOpener({
    now,
    ...(options.openDelivery?.lifetimeMs === undefined ? {} : { lifetimeMs: options.openDelivery.lifetimeMs }),
    ...(options.openDelivery?.marginMs === undefined ? {} : { marginMs: options.openDelivery.marginMs }),
    ...(options.openDelivery?.confirmWaitMs === undefined ? {} : { confirmWaitMs: options.openDelivery.confirmWaitMs }),
    log,
  });
  type IdentityRefusal = (status: 401 | 503, cookies?: readonly string[]) => void;
  interface Guard {
    res: ServerResponse;
    /** Writes this request's identity refusal (set by `handle` for this gateway's routes, by luxel-host for a page). */
    refuse: IdentityRefusal;
    /** The session the request acts with, once it is known (`carry`). */
    session: GatewaySession | null;
    /** The ledger: the session opened for this request (registered before the store was called). */
    open?: SessionOpen;
    /** Set once the store answered the open: what the delivering response carries. */
    opened?: { session: GatewaySession; setCookie: string };
    /** M-END: the session this request is ending and its user's revocation counter as read right before the end. */
    ending?: { session: GatewaySession; mark: number | string | null };
    /** The request ended its own session: its credential alone is asked, and a refusal keeps these clearing cookies. */
    ended?: readonly string[];
    /** Resolves when the held response was decided: true when it was written, false when it was replaced or dropped. */
    settled?: Promise<boolean>;
    /** The response being written is an identity refusal: nothing is asked for it; an open is closed first. */
    refusing: boolean;
    phase: 'armed' | 'deciding' | 'passed';
  }
  const guards = new WeakMap<IncomingMessage, Guard>();
  /**
   * S1q (ADR-065 §21, finding 6): responses whose client left before they finished. Watched from the request's start
   * (before any store call that opens a session), so a close that fires while an open is in flight is never missed.
   */
  const closedResponses = new WeakSet<ServerResponse>();
  const watched = new WeakSet<ServerResponse>();
  function watchResponse(req: IncomingMessage, res: ServerResponse): void {
    if (watched.has(res)) return;
    watched.add(res);
    res.once('close', () => {
      if (!res.writableFinished) closedResponses.add(res);
      // The owner's boundary (decision set 7, item 1): after the head is written there are NO store calls. A
      // response whose head has left delivered its session as far as this host can know: a client that leaves in
      // the middle of the body changes nothing here (a revocation applies to the next request).
      if (res.headersSent) return;
      const open = guards.get(req)?.open;
      if (open?.state === 'held') void open.close('closed');
      // The client left while the store confirmed, before anything of the response was written: nobody holds the
      // id of that session, and it is closed again.
      else if (open?.state === 'confirming' || open?.state === 'confirmed') {
        log('warn', 'luxel.session.check', { reason: 'client-left' });
        void open.end('closed');
      }
    });
  }
  const responseGone = (res: ServerResponse) => closedResponses.has(res) || res.destroyed;

  /** The headers object of a `writeHead` call, if it was given as one. */
  const headersOf = (args: unknown[]): { at: number; headers: Record<string, unknown> } | undefined => {
    for (const at of [1, 2]) {
      const value = args[at];
      if (value !== null && typeof value === 'object' && !Array.isArray(value)) return { at, headers: value as Record<string, unknown> };
    }
    return undefined;
  };

  /** The guard of a request: created (and its response held) on the first call; `refuse` replaces the refusal writer. */
  function guard(req: IncomingMessage, res: ServerResponse, refuse?: IdentityRefusal): Guard {
    const existing = guards.get(req);
    if (existing) {
      if (refuse) existing.refuse = refuse;
      return existing;
    }
    type Call = (...args: unknown[]) => unknown;
    // Every way a head or a byte leaves a response: `flushHeaders` sends the head without a `writeHead`.
    const target = res as unknown as { writeHead: Call; write: Call; end: Call; flushHeaders: Call };
    const original = { writeHead: target.writeHead, write: target.write, end: target.end, flushHeaders: target.flushHeaders };
    const restore = () => {
      target.writeHead = original.writeHead;
      target.write = original.write;
      target.end = original.end;
      target.flushHeaders = original.flushHeaders;
    };
    const g: Guard = {
      res,
      refuse:
        refuse ??
        ((status, cookies) => {
          // Written through the response (not past it), so the replaced response's security headers are added.
          res.writeHead(status, { ...API_HEADERS, 'Content-Type': 'text/plain; charset=utf-8', ...(status === 503 ? { 'Retry-After': '5' } : {}), ...(cookies?.length ? { 'Set-Cookie': [...cookies] } : {}) });
          res.end(status === 503 ? 'Service Unavailable' : 'Unauthorized');
        }),
      session: null,
      refusing: false,
      phase: 'armed',
    };
    guards.set(req, g);
    watchResponse(req, res);
    const queue: { name: keyof typeof original; args: unknown[] }[] = [];
    let ended = false;
    let settle: (passed: boolean) => void = () => {};
    g.settled = new Promise<boolean>((resolve) => {
      settle = resolve;
    });
    /** Writes what was held, in order, and lets every later write through. */
    const release = () => {
      restore();
      g.phase = 'passed';
      for (const call of queue) original[call.name].apply(res, call.args);
      settle(true);
    };
    /** The held response is not sent (replaced by a refusal, or its client left): nothing more of it is taken. */
    const drop = () => {
      target.writeHead = () => res;
      target.write = () => true;
      target.end = () => res;
      target.flushHeaders = () => undefined;
      g.phase = 'passed';
      settle(false);
    };
    /** The security headers of the held response, read once: a second replacement (the first one's writer threw) keeps them too. */
    let keptOnce: Record<string, string | string[]> | undefined;
    /**
     * M-REPLACE: a fixed answer in place of the held response, with that response's security headers: the identity
     * refusal (401, 503), or the fixed 500 of a gate that failed (S1t: the failure path keeps the Content Security
     * Policy and Trusted Types of the response it replaces, like every other replacement).
     */
    const replace = (status: 401 | 503 | 500) => {
      if (!keptOnce) {
        const first = queue[0]?.name === 'writeHead' ? headersOf(queue[0].args)?.headers : undefined;
        keptOnce = {};
        for (const [name, value] of [...Object.entries(res.getHeaders()), ...Object.entries(first ?? {})]) {
          if (SECURITY_HEADERS.has(name.toLowerCase()) && value !== undefined) keptOnce[name.toLowerCase()] = Array.isArray(value) ? value.map(String) : String(value);
        }
      }
      const kept = keptOnce;
      // A cookie the framework set on the response before its handler ran (the gate's clearing cookie) is kept with
      // a refusal; the 500 carries no cookie.
      const cookie = status === 500 ? undefined : res.getHeader('Set-Cookie');
      for (const name of res.getHeaderNames()) res.removeHeader(name);
      if (cookie !== undefined) res.setHeader('Set-Cookie', cookie as string | string[]);
      restore();
      g.phase = 'passed';
      // The answer's own head, with the kept security headers over it.
      target.writeHead = (...args: unknown[]) => {
        target.writeHead = original.writeHead;
        const given = headersOf(args);
        const own = Object.fromEntries(Object.entries(given?.headers ?? {}).filter(([name]) => !(name.toLowerCase() in kept)));
        return original.writeHead.call(res, args[0], { ...own, ...kept });
      };
      try {
        if (status === 500) {
          res.writeHead(500, { ...API_HEADERS, 'Content-Type': 'text/plain; charset=utf-8' });
          res.end('Internal Server Error');
        } else g.refuse(status, g.ended);
      } finally {
        // Whatever the replaced response's handler writes after this is not taken.
        drop();
      }
    };
    /**
     * A response that does not deliver the session opened for its request carries nothing of that session: the
     * CSRF token a handler's answer was given (a 500 written in place of a state keeps the state's framework
     * headers) is taken off the held head. The cookie is only ever added by `finish`, to the response that keeps
     * the session.
     */
    const withoutSession = () => {
      for (const name of res.getHeaderNames()) if (SESSION_HEADERS.has(name.toLowerCase())) res.removeHeader(name);
      const first = queue[0]?.name === 'writeHead' ? queue[0] : undefined;
      const given = first ? headersOf(first.args) : undefined;
      if (first && given) first.args[given.at] = Object.fromEntries(Object.entries(given.headers).filter(([name]) => !SESSION_HEADERS.has(name.toLowerCase())));
    };
    /** M-CRED, synchronous: the status of the refusal, or undefined when the credential holds. */
    const lastCheck = (): 401 | 503 | undefined => {
      const answer = credentialNow(req);
      return answer === 'holds' ? undefined : answer === 'unavailable' ? 503 : 401;
    };
    /**
     * How the gate leaves a held response. `send`: it is written (`keep`: it is the response that delivers the
     * session opened for its request, confirmed by the store and checked after that). `refuse`: the identity
     * refusal in its place. `fail`: the gate itself failed. `gone`: its client left.
     */
    type Exit = { kind: 'send'; keep: boolean } | { kind: 'refuse'; status: 401 | 503; why: string } | { kind: 'fail' } | { kind: 'gone' };
    /** The exit of a refused check. An open that outlived its lifetime ended by itself: the generic 503 (the request can be sent again), not a 401. */
    const refusal = (answer: { status: 401 | 503 }, when = ''): Exit => {
      const outlived = answer.status === 401 && g.open !== undefined && g.open.state !== 'closed' && now() >= g.open.deadline;
      return { kind: 'refuse', status: outlived ? 503 : answer.status, why: `${answer.status === 503 ? 'outage' : outlived ? 'outlived' : 'credential'}${when}` };
    };
    /**
     * The cookie of the session this response delivers, put on the held head. Called by `finish` alone, in the turn
     * that writes the response, after the last check: no refusal and no other response can carry it.
     */
    const withCookie = (setCookie: string) => {
      const head = queue[0]?.name === 'writeHead' ? queue[0] : undefined;
      const given = head ? headersOf(head.args) : undefined;
      const key = given ? Object.keys(given.headers).find((name) => name.toLowerCase() === 'set-cookie') : undefined;
      if (head && given && key !== undefined) {
        const others = given.headers[key];
        head.args[given.at] = { ...given.headers, [key]: [...(Array.isArray(others) ? others.map(String) : [String(others)]), setCookie] };
      } else res.appendHeader('Set-Cookie', setCookie);
    };
    /**
     * The decision: what is asked before the held response leaves. It writes NOTHING (S1u): no head, no cookie,
     * for no method. What happens to the response is `finish`'s.
     */
    const pass = async (): Promise<Exit> => {
      const refusing = g.refusing;
      const answer = refusing ? ({ ok: true } as const) : await decide(req);
      if (!answer.ok) return refusal(answer);
      const head = queue[0]?.name === 'writeHead' ? queue[0] : undefined;
      const status = head ? Number(head.args[0]) : res.statusCode;
      if (g.open && g.open.state === 'held' && g.opened && !refusing && status < 400 && !responseGone(res)) {
        const open = g.open;
        // M-CRED once more, in the turn of the confirmation's first call (nothing is awaited between this answer
        // and that call).
        const late = lastCheck();
        if (late) return refusal({ status: late });
        // S1u (the owner's boundary: the response is the refusal). The response that delivers a session is held
        // WHOLE while the store confirms the session, and nothing of it leaves until the confirmation has settled
        // and the request was checked once more after it: open (provisional) → load and render into the held
        // response → confirm (awaited, bounded) → the one check again → head and body. So a refusal found at any
        // of these steps is still a refusal (401 or 503, with the security headers, without cookie or data), and
        // the id of the session has reached nobody.
        const confirmation = await open.confirm(() => lastCheck() === undefined);
        if (responseGone(res)) return { kind: 'gone' };
        if (confirmation !== 'confirmed') {
          // Not confirmed. `gone`: the store answered that the session is not live (it outlived its lifetime, or
          // was revoked): the one check says which refusal. `unknown` (no answer within the bound, a call that
          // failed, an answer that is neither): the generic 503. In both cases `finish` ends the session first.
          if (confirmation === 'gone') {
            const gone = await decide(req);
            if (!gone.ok) return refusal(gone, '-at-confirmation');
          }
          const last = lastCheck();
          return last ? refusal({ status: last }, '-at-confirmation') : { kind: 'refuse', status: 503, why: 'unconfirmed' };
        }
        // E4 x E6 (r2 review, major 1): the session's deadline is its DELIVERY CUTOFF, one value (this host's clock)
        // shared with the store's orphan sweep, which keeps a confirmed, unread session until that deadline plus
        // twice the clock margin plus unusedMs (any host's clock within the margin: never before this host passes the
        // deadline). The confirmation's answer AND the final read below must both be back before it: a reply that
        // comes later (a confirmation answered late, a slow read) is the generic 503 and the session is ended,
        // whether or not a sweep took it meanwhile. So a read answered before the cutoff ran before any sweep could
        // remove the session, and the answer never depends on which host swept first.
        if (now() >= open.deadline) return { kind: 'refuse', status: 503, why: 'outlived-at-confirmation' };
        // The final check, after the confirmation: the credential, the key set, and the session in the store (a
        // revocation, an expiry or an outage that landed while the store confirmed).
        // B3 (0.2.0-beta.1): the same cutoff BOUNDS this read, not only judges its answer. It is waited for until the
        // deadline at most; a read still out then (a row lock that holds the store's update of the session, a lost
        // reply) is the same generic 503, and `finish` ends the session (the bounded undo) before it is written. The
        // store is told the remaining time, so a call that waits is stopped there and does not hold its connection;
        // whatever it answers later is ignored (this answer is already decided).
        const still = await byCutoff(decide(req, undefined, { timeoutMs: Math.max(1, Math.floor(open.deadline - now())) }), open.deadline);
        if (still === 'late' || now() >= open.deadline) return { kind: 'refuse', status: 503, why: 'outlived-after-confirmation' };
        if (!still.ok) return refusal(still, '-after-confirmation');
        // B3 fix round 3 (ADR-065 §26): the session was opened SEALED: confirmed, but still no session for any other
        // reader, and still ending by itself at this deadline. Every refusal above leaves it so, whatever became of
        // its abandon. It is unsealed here, once, after the last store read and before anything is written. `false`
        // (the store knows it unsealed nothing): the generic 503; the session stays sealed. Any other outcome (true;
        // a call that failed or is still out at the cutoff, which may have been applied): the response is sent, since
        // a refusal could then leave a session that can be used; a session that stayed sealed ends at its deadline
        // (the cookie then names no session, and the next request opens one).
        const unseal = options.unsealSession;
        if (unseal && g.opened) {
          const sealed = g.opened.session;
          const call = Promise.resolve()
            .then(() => unseal(sealed, { timeoutMs: Math.max(1, Math.floor(open.deadline - now())) }))
            .catch((): unknown => undefined);
          const unsealed = await byCutoff(call, open.deadline);
          if (unsealed === false) return { kind: 'refuse', status: 503, why: 'unconfirmed' };
          if (unsealed !== true) log('error', 'luxel.session.confirm', { reason: 'confirm-unacknowledged' });
        }
        return { kind: 'send', keep: true };
      }
      if (g.open) {
        // Any other response of a request that opened a session: the session is ended first (acknowledged, or ended
        // by its deadline), and nothing of it leaves with the response.
        await g.open.end(refusing ? 'refused' : 'another-response');
        withoutSession();
        if (!refusing) {
          // The closure was awaited: the request's credential once more (its session is gone; nothing else to ask).
          const again = await decide(req);
          if (!again.ok) return refusal(again);
          // A success of a request whose session was closed (a path that went on after the open was refused, or
          // wrote before the open was handed over) has no session to stand on: the refusal in its place.
          if (status < 400) return { kind: 'refuse', status: 401, why: 'no-session' };
        }
      }
      return { kind: 'send', keep: false };
    };
    /**
     * The gate's ONE exit (ADR-065 §24, M-GATE; S1t, S1u). Every way out of the decision comes here: a response
     * that is sent, a refusal, a failure of the gate itself (a throw anywhere in `pass`), a client that left.
     *
     * INVARIANT (the owner's decision set 7): nothing of a response leaves before its exit is decided, and after its
     * head is written nothing is asked of the store. The one response that keeps the session opened for its request
     * is the one whose confirmation the store answered and that passed the check after it (the last check); its
     * cookie is added here, in the turn that writes it. Every other exit CLOSES that session first, in whatever
     * state it is (`SessionOpen.end`): the store's abandon, retried until it is acknowledged or the session's
     * deadline plus the clock margin has passed (bounded: item 3). Only then is anything written: the refusal (401,
     * 503) or the fixed 500, whole, in place of the held response, with no cookie. A close that was not
     * acknowledged within the bound leaves either a session that ended by itself (never confirmed) or the confirmed
     * orphan of item 7, which the opener reports; the answer is not held any longer. A client that leaves before
     * anything was written has its session closed too (`watchResponse`); one that leaves after the head does not
     * change the store.
     */
    const finish = async (exit: Exit): Promise<void> => {
      // A head that left past the gate (written through something else than the response the gate holds; the gate
      // itself writes none before this exit): nothing can replace it and no cookie can be added to it, so the
      // response that was to keep its session cannot deliver it. Treated as a failure of the gate: the session is
      // closed like for any other exit that does not keep it.
      let out: Exit = res.headersSent && exit.kind === 'send' && exit.keep ? { kind: 'fail' } : exit;
      for (;;) {
        const keep = out.kind === 'send' && out.keep;
        const open = g.open;
        if (open && !keep) {
          const asked = open.state === 'confirming' || open.state === 'confirmed';
          // Bounded (set 7, item 3): acknowledged by the store, or its retries are exhausted at the deadline plus
          // the clock margin; the answer below is written either way (an unacknowledged close of a session that may
          // be confirmed is the orphan of item 7, reported by the opener).
          const closure = await open.end(out.kind === 'refuse' ? out.why : out.kind === 'fail' ? 'failure' : out.kind === 'gone' ? 'closed' : 'another-response');
          if (asked) log('warn', 'luxel.session.check', { reason: out.kind === 'refuse' ? 'closed-again-refused' : out.kind === 'fail' ? 'closed-again-gate-failed' : 'closed-again-client-left', closure });
          withoutSession();
        }
        // A response is sent in the turn of a check's answer (M-CRED, synchronous): nothing is awaited from here to
        // the write. A response that would keep its session and fails this check goes round once more, as a refusal.
        const late = out.kind === 'send' && !g.refusing ? lastCheck() : undefined;
        if (!late) break;
        out = refusal({ status: late });
        if (!keep) break;
      }
      // Nothing is sent to a client that left. A response that was to keep its session is not sent then: the
      // session is ended here as well (the closure the response's own close asks for; one promise).
      if (out.kind === 'gone' || responseGone(res)) {
        if (g.open && out.kind === 'send' && out.keep) await g.open.end('closed');
        return drop();
      }
      if (res.headersSent) {
        // A head left past the gate (see above). A response that carries no session goes on; any other ends here
        // (its session was closed in the loop above; no store call follows).
        if (out.kind === 'send' && !out.keep) return release();
        res.destroy();
        return drop();
      }
      if (out.kind === 'send') {
        if (out.keep && g.opened) withCookie(g.opened.setCookie);
        return release();
      }
      return replace(out.kind === 'fail' ? 500 : out.status);
    };
    const intercept = (name: keyof typeof original) => (...args: unknown[]) => {
      // After the held end, and a second head, nothing more is taken (the first response is the response).
      if (ended || (name === 'writeHead' && queue.some((call) => call.name === 'writeHead'))) return name === 'write' ? true : res;
      queue.push({ name, args });
      if (name === 'end') ended = true;
      if (g.phase === 'armed') {
        g.phase = 'deciding';
        void pass()
          .catch((failure: unknown): Exit => {
            log('error', 'luxel.failure', { reason: 'response-gate', ...failureFields(failure) });
            return { kind: 'fail' };
          })
          .then(finish)
          .catch((failure: unknown) => {
            // The exit itself failed (a credential hook or a refusal writer that threw): once more, as a failure of
            // the gate (the session ended, then the fixed 500).
            log('error', 'luxel.failure', { reason: 'response-gate-write', ...failureFields(failure) });
            return finish({ kind: 'fail' });
          })
          .catch(() => {
            // Nothing can be written: the session, if one was opened, is ended (the same closure) before the
            // connection is cut.
            void (g.open ? g.open.end('failure') : Promise.resolve('acknowledged' as const)).then(() => {
              res.destroy();
              drop();
            });
          });
      }
      return name === 'write' ? true : res;
    };
    target.writeHead = intercept('writeHead');
    target.write = intercept('write');
    target.end = intercept('end');
    target.flushHeaders = intercept('flushHeaders');
    return g;
  }

  /**
   * B3 (0.2.0-beta.1): `work`, or 'late' once `deadline` (this host's clock, the session's delivery cutoff) has
   * passed, whichever comes first. The clock may be injected: it is polled, never scheduled once. `work` is not
   * cancelled; its later answer (or rejection) is dropped.
   */
  function byCutoff<T>(work: Promise<T>, deadline: number): Promise<T | 'late'> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    let done = false;
    const late = new Promise<'late'>((resolve) => {
      const tick = () => {
        if (done) return;
        if (now() >= deadline) return resolve('late');
        timer = setTimeout(tick, Math.max(1, Math.min(200, deadline - now())));
      };
      tick();
    });
    return Promise.race([work, late]).finally(() => {
      done = true;
      clearTimeout(timer);
    });
  }
  /**
   * The one check before a response (and, for a streamed page, before its data): no key set outage, the request's
   * token (if any) still valid by the clock and against the key set held now, and the session the request acts with
   * still in the store for the same user (`sessionLive`). `session`: asked for another session than the request's
   * (luxel-host, a streamed page's data). Without the identity hooks it passes.
   */
  async function decide(req: IncomingMessage, session?: GatewaySession | null, bound?: { timeoutMs: number }): Promise<{ ok: true } | { ok: false; status: 401 | 503 }> {
    if (!gated) return { ok: true };
    // 1. M-CRED. An observed key set outage refuses every response, with or without a session or a credential
    //    (S1s, finding 2). A token that no longer holds goes on to the store read below, which ends its session.
    if (credentialNow(req) === 'unavailable') return { ok: false, status: 503 };
    const g = guards.get(req);
    // A request that ended its own session, or whose open was closed, has no session left: its credential alone.
    const carried = g?.ended ? null : g?.open ? (g.open.state === 'closed' ? null : (g.opened?.session ?? null)) : session !== undefined ? session : (g?.session ?? null);
    const subject = carried && carried !== STATIC_SESSION ? carried : null;
    // S1u: a provisional session is resolved for nobody but the request that opened it: asked that way only for the
    // session on this request's own ledger.
    const own = subject !== null && g?.open !== undefined && g.opened !== undefined && subject === g.opened.session;
    let holds = true;
    let failed = false;
    const live = options.sessionLive;
    // 2. The session the request acts with, read in the store once more (and, with it, the request's token against
    //    that session). No session and no gateway token: there is nothing to read.
    if (live && (subject || g?.ended || options.credentialCarried?.(req) === true)) {
      try {
        holds = await (own ? live(req, subject, undefined, { provisional: true, ...(bound ? { timeoutMs: bound.timeoutMs } : {}) }) : live(req, subject));
      } catch {
        failed = true;
        log('error', 'luxel.session.check', { reason: 'check-failed' });
      }
    }
    // M-END: a request that ended its own session: its user's revocation counter once more. A user revoked while the
    // session was being ended gets the refusal (with the clearing cookie), not what the handler produced.
    const mark = options.revocationMark;
    if (holds && !failed && mark && g?.ended && g.ending) {
      const ending = g.ending;
      try {
        if ((await mark(ending.session)) !== ending.mark) holds = false;
      } catch {
        failed = true;
        log('error', 'luxel.session.check', { reason: 'epoch-unreadable' });
      }
    }
    // M-CRED again, after the store's answer: nothing is awaited after it.
    const last = credentialNow(req);
    if (failed || last === 'unavailable') return { ok: false, status: 503 };
    if (!holds || last === 'invalid') return { ok: false, status: 401 };
    return { ok: true };
  }
  /**
   * M-CRED as this gateway asks it: synchronous. The outage first (`sessionsFrozen`), then the host's credential check
   * for the request (`credentialNow`).
   */
  function credentialNow(req: IncomingMessage): 'holds' | 'unavailable' | 'invalid' {
    if (options.sessionsFrozen?.()) return 'unavailable';
    return options.credentialNow?.(req) ?? 'holds';
  }
  /** The session the request acts with, for its guard (no guard: nothing to record). */
  const carry = (req: IncomingMessage, session: GatewaySession | null): void => {
    const g = guards.get(req);
    if (g) g.session = session;
  };
  /** The request ended its own session: from here its credential alone is asked, and a refusal keeps `cookies`. */
  const endedOwn = (req: IncomingMessage, cookies: readonly string[]): void => {
    const g = guards.get(req);
    if (g) g.ended = cookies;
  };
  /**
   * The ledger entry of a session opened for this request. `open`: the handle of the open path (the gate's, a
   * visitor's). A bare `undo` (a host that opened the session itself) is wrapped: it must have opened the session
   * provisional, with a deadline no later than this gateway's delivery lifetime from now. When the response is
   * already gone (its client left while the store answered), the close starts at once and its promise is returned
   * for the caller to await; otherwise null.
   */
  function holdOpen(req: IncomingMessage, res: ServerResponse, held: { session: GatewaySession; setCookie: string; open?: SessionOpen; undo?: () => Promise<unknown> }): Promise<boolean> | null {
    const g = guard(req, res);
    const confirmSession = options.confirmSession;
    g.open = held.open ?? opener.begin({ abandon: async () => void (await held.undo?.()), confirm: async () => (confirmSession ? confirmSession(held.session) : true) }, held.session.id);
    g.opened = { session: held.session, setCookie: held.setCookie };
    if (responseGone(res)) return g.open.close('closed').then(() => true);
    return null;
  }
  /** After an awaited call, for a request that holds an open only: the check again (an early refusal). */
  async function stillHeld(req: IncomingMessage): Promise<{ ok: true } | { ok: false; status: 401 | 503 }> {
    const open = guards.get(req)?.open;
    if (!open) return { ok: true };
    if (open.state === 'closed') {
      await open.close('closed');
      return { ok: false, status: 401 };
    }
    return decide(req);
  }
  /** Whether this request holds an open whose confirmation was not asked yet (its page is buffered, never streamed). */
  const isHeld = (req: IncomingMessage) => guards.get(req)?.open?.state === 'held';
  /**
   * This gateway's identity refusal (the generic 401 or 503). It is written past the gate's check (it is the
   * refusal), after any open of the request was closed.
   */
  function refuseNow(res: ServerResponse, context: Parameters<typeof respond>[3], status: 401 | 503, cookies?: readonly string[]): void {
    const g = guards.get(res.req);
    if (g) g.refusing = true;
    // S1-A (set 7, item 5): THE cookie-clearing writer. A refusal of a request whose close of its session was not
    // acknowledged (the session may still be in the store) clears the cookie, whichever path refused it.
    const clearing = cookies?.length ? undefined : options.clearingCookie?.(res.req);
    const cookie = cookies?.length ? { 'Set-Cookie': [...cookies] } : clearing ? { 'Set-Cookie': [clearing] } : {};
    if (status === 503) error(res, 503, 'INTERNAL', 'Servicio no disponible.', 'retry', context, { retryAfterMs: 5000 }, { 'Retry-After': '5', ...cookie });
    else error(res, 401, 'UNAUTHENTICATED', 'Sesión no válida.', 'none', context, {}, cookie);
  }
  /** S1o: after an awaited call, the open held for this request still holds; false after writing the refusal. */
  async function held(req: IncomingMessage, res: ServerResponse, context: Parameters<typeof respond>[3]): Promise<boolean> {
    const answer = await stillHeld(req);
    if (answer.ok) return true;
    refuseNow(res, context, answer.status);
    return false;
  }
  /**
   * M-END: right before this request ends a session (a sign-out, an event that signs out): its credential still
   * holds and no outage is observed. False after writing the refusal; nothing was ended.
   */
  async function mayEnd(req: IncomingMessage, res: ServerResponse, context: Parameters<typeof respond>[3], session: GatewaySession): Promise<boolean> {
    const live = options.sessionLive;
    if (live && !(await fixedFailure(() => live(req, session), 'the session check failed'))) {
      refuseNow(res, context, options.sessionsFrozen?.() ? 503 : 401);
      return false;
    }
    // M-EPOCH: the user's revocation counter as it is now, for the check before the answer (`decide`).
    const mark = options.revocationMark;
    const g = guards.get(req);
    if (mark && g) g.ending = { session, mark: await fixedFailure(() => mark(session), 'the revocation counter could not be read') };
    // M-CRED, synchronous, with nothing awaited between it and the end.
    const still = credentialNow(req);
    if (still !== 'holds') {
      refuseNow(res, context, still === 'unavailable' ? 503 : 401);
      return false;
    }
    return true;
  }

  /**
   * S1-A (the owner's boundary, set 7, item 5): this request ends its own session (a sign-out, an event that signs
   * out). Under the identity hooks an end the store did not acknowledge (luxel-host: after the identity gate's bounded
   * retries and its abandon) fails the request closed: the generic 503, written by the cookie-clearing writer
   * (`refuseNow`), so the cookie is cleared when the session may still be in the store. null after writing it. The
   * store's error is not logged (it may quote the id). Without the hooks a failure goes on, as before.
   */
  async function endOwn(req: IncomingMessage, res: ServerResponse, context: Parameters<typeof respond>[3], session: GatewaySession): Promise<string | null> {
    const end = options.endSession as NonNullable<GatewayOptions['endSession']>;
    if (!gated) return end(session, req);
    try {
      return await end(session, req);
    } catch {
      log('error', 'luxel.session.close', { reqId: context.reqId, route: context.route, reason: 'close-unacknowledged' });
      refuseNow(res, context, 503);
      return null;
    }
  }

  /**
   * ADR-065 §24 (M-OPEN): the one place a visitor session is opened (a public view's state, a public page). Under
   * gateway identity the open goes through the one open path (`opener.run`): no open during a key set outage or
   * for identity headers without a verified token; the id and its deadline are chosen, and given to the request's
   * ledger, before the store is called; the session is PROVISIONAL; after the store's answer the request's identity
   * is asked again. The section has one exit that hands the open on (held: the response gate delivers or closes it);
   * every other one closes it before any answer is written.
   */
  async function openVisitor(req: IncomingMessage | null, res?: ServerResponse): Promise<{ ok: true; session: GatewaySession; setCookie: string; open?: SessionOpen; undo?: () => Promise<unknown> } | { ok: false; status: 401 | 503 }> {
    const start = startSession;
    if (!start) throw new Error('openVisitor: no session starter');
    if (!gated) {
      const started = await start({ id: newSessionId() });
      return { ok: true, session: started.session, setCookie: started.setCookie };
    }
    // A refused open must be closed again, and one that is kept confirmed: both hooks are required before anything opens.
    const end = options.abandonSession ?? options.endSession;
    if (!end) throw new Error('openVisitor: a refused open cannot be closed without endSession');
    const confirmSession = options.confirmSession;
    if (!confirmSession) throw new Error('openVisitor: an open cannot be kept without confirmSession (the session store\'s confirm)');
    if (options.sessionsFrozen?.()) return { ok: false, status: 503 };
    // S1k (ADR-065 §16): a request with identity headers and no verified token gets no session of any kind.
    if (req && options.unverifiedIdentity?.(req)) return { ok: false, status: 401 };
    // The owner's boundary (set 7, item 4): never for a HEAD request. Its callers answer one without opening (a
    // page: `pageSession`; a view's state takes GET alone); this is the rule in the one place that opens.
    if (req?.method === 'HEAD') return { ok: false, status: 401 };
    const asSession = (id: string): GatewaySession => ({ id, userId: null, csrfToken: '' });
    const g = req && res ? guard(req, res) : undefined;
    return opener.run<{ ok: true; session: GatewaySession; setCookie: string; open: SessionOpen; undo: () => Promise<unknown> } | { ok: false; status: 401 | 503 }>(
      { abandon: (id) => end(asSession(id)), confirm: (id) => confirmSession(asSession(id)) },
      async (open) => {
        const started = await start({ id: open.id, pendingUntil: open.deadline, clockMarginMs: open.marginMs, ...(options.unsealSession ? { sealed: true } : {}) });
        if (started.session.id !== open.id) {
          // S1l: the session it answered with is closed too.
          open.alsoClose(started.session.id);
          log('error', 'luxel.session.store', { reason: 'id-not-kept' });
          return { ok: false, status: 503 };
        }
        const live = options.sessionLive;
        const holds = live && req ? await fixedFailure(() => live(req, null), 'the session check failed') : true;
        if (options.sessionsFrozen?.()) return { ok: false, status: 503 };
        if (!holds) return { ok: false, status: 401 };
        if (g) g.opened = { session: started.session, setCookie: started.setCookie };
        return { ok: true, session: started.session, setCookie: started.setCookie, open, undo: () => open.close('undo') };
      },
      g
        ? (open) => {
            g.open = open;
          }
        : undefined,
    );
  }


  async function handleLogout(req: IncomingMessage, res: ServerResponse, context: Parameters<typeof respond>[3]) {
    req.resume();
    /**
     * S1-A (the owner's boundary, set 7, item 5): every refusal of the sign-out route leaves through a writer that
     * clears the session cookie when a close this request asked for was not acknowledged (`clearingCookie`); the
     * identity refusals through `refuseNow`, the others through this one.
     */
    const deny = (status: number, code: ErrorCode, message: string, recovery: Recovery, at: Parameters<typeof respond>[3], extras: { retryAfterMs?: number } = {}, headers: Record<string, string> = {}): void => {
      const clearing = options.clearingCookie?.(req);
      error(res, status, code, message, recovery, at, extras, clearing ? { ...headers, 'Set-Cookie': clearing } : headers);
    };
    // Sprint 13.5 (A8, review): another method, or no session store: no session is read (no store
    // work); the address's bucket, then the refusal.
    if (req.method !== 'POST' || !options.endSession) {
      if (!(await addressAllows(req, res, context))) return;
      if (req.method !== 'POST') return deny(405, 'VALIDATION', 'Método no permitido.', 'none', context, {}, { Allow: 'POST' });
      return deny(404, 'NOT_FOUND', 'No encontrado.', 'none', context);
    }
    const { session, bucket } = await sessionAndBucket(req);
    if (!bucket.ok) return deny(429, 'RATE_LIMITED', 'Demasiadas solicitudes.', 'retry', context, { retryAfterMs: bucket.retryAfterMs }, { 'Retry-After': String(Math.ceil(bucket.retryAfterMs / 1000)) });
    if (req.headers['sec-fetch-mode'] === 'navigate') {
      if (options.logoutRedirect === undefined || !logoutFormAllowed(req)) return deny(403, 'FORBIDDEN', 'Origen no permitido.', 'none', context);
      // E5 (r2 review, major 2; S1k): identity headers without a verified token are refused here too, and never sent
      // on to the gateway's sign-out (following that redirect could end the browser's gateway session). A clearing
      // cookie this request already earned (the identity gate closed the session its cookie named) stays on the
      // refusal: the gate set it on the response before this handler ran, and `deny` adds the close's own.
      if (options.unverifiedIdentity?.(req)) return deny(401, 'UNAUTHENTICATED', 'Sesión no válida.', 'none', context);
      // S1 review round 8: the request's credential again, right before the session ends (the rate limiter may
      // have waited past the token's time, or a refresh may have retired its key).
      if (session && !(await mayEnd(req, res, context, session))) return;
      const cleared = session ? await endOwn(req, res, context, session) : undefined;
      if (cleared === null) return;
      if (cleared !== undefined) endedOwn(req, [cleared]);
      // Sprint 12.6 E5: the gateway's sign-out, when declared, only now that this session has ended.
      res.writeHead(303, { ...API_HEADERS, Location: options.gatewaySignOut ?? options.logoutRedirect, 'Content-Length': '0', ...(cleared === undefined ? {} : { 'Set-Cookie': cleared, 'Clear-Site-Data': '"cache"' }) }).end();
      log('info', 'luxel.logout', { reqId: context.reqId, route: context.route, status: 303, ms: now() - context.started });
      return;
    }
    if (!fetchMetadataAllows(req, true) || !isSameOrigin(req)) return deny(403, 'FORBIDDEN', 'Origen no permitido.', 'none', context);
    if (!session) return deny(401, 'UNAUTHENTICATED', 'Sesión no válida.', 'none', context);
    const csrf = req.headers['x-csrf-token'];
    if (typeof csrf !== 'string' || !constantTimeEqual(csrf, session.csrfToken)) return deny(403, 'FORBIDDEN', 'Token CSRF ausente o inválido.', 'none', { ...context, session });
    if (!(await mayEnd(req, res, { ...context, session }, session))) return;
    const cleared = await endOwn(req, res, { ...context, session }, session);
    if (cleared === null) return;
    endedOwn(req, [cleared]);
    res.writeHead(204, { ...API_HEADERS, 'Set-Cookie': cleared, 'Clear-Site-Data': '"cache"' }).end();
    log('info', 'luxel.logout', { reqId: context.reqId, route: context.route, status: 204, ms: now() - context.started });
  }

  const gateway = {
    /** A view generated at run time (a dynamic surface, checked by luxel check before this). */
    register(adapter: ViewAdapter, manifest: StaticManifest, contractView?: string): void {
      if (adapter.viewId !== manifest.viewId) throw new Error('register: adapter and manifest of different views');
      if (views.has(adapter.viewId) && !dynamic.has(adapter.viewId)) throw new Error(`register: "${adapter.viewId}" is a compiled view`);
      if (signInSpec(adapter.viewId) || (contractView !== undefined && signInSpec(contractView))) throw new Error('register: a dynamic surface cannot use a static or sign-in view');
      requireCheckedWrites(adapter, contractView, manifest);
      views.set(adapter.viewId, adapter);
      dynamic.set(adapter.viewId, { manifest, ...(contractView === undefined ? {} : { contractView }) });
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
     * session, or of its address when it has none (a static page, a first visit). Sprint 13.5 (A8,
     * SEC-ANON-LIMIT): without a session it also takes the address's token of the event limiter
     * (`a:<address>`), the budget one address shares with its state loads and events.
     */
    /**
     * Sprint 13.5 (A8, review): a token of the address's bucket (`a:<address>`) for an answer luxel-host
     * gives without reading a session (a page's 405, a route redirect, a 404).
     */
    takeAddress(req: IncomingMessage, bucket: 'a' | 'r' = 'a'): RateLimitResult | Promise<RateLimitResult> {
      // `r:<address>`: the route redirects' own bucket (ADR-066, decision 5: the shared one conflicts
      // with a protected assertion, tests/security/s12-3-route-table.test.mjs test 2).
      return limiter.take(`${bucket}:${addressKey(req)}`);
    },
    async takeLoad(req: IncomingMessage, session: GatewaySession | null): Promise<RateLimitResult> {
      if (!session) {
        const shared = await limiter.take(`a:${addressKey(req)}`);
        if (!shared.ok) return shared;
      }
      return loadLimiter.take(session ? `l:s:${sessionBinding(session.id)}` : `l:a:${addressKey(req)}`);
    },
    // Sprint 13.5 (S1, owner's boundary): `req` lets a visitor open ask the request's identity again after the
    // store call (`sessionLive`); `{ unauthenticated }` is that check's refusal (the opened session closed again).
    async pageSession(
      cookieHeader: string | undefined,
      viewIds: readonly string[],
      resolved?: GatewaySession | null,
      address?: string | IncomingMessage,
      req = typeof address === 'object' ? address : undefined,
    ): Promise<{ session: GatewaySession; setCookie?: string; open?: SessionOpen; undo?: () => Promise<unknown> } | { limited: number } | { forbidden: true } | { unavailable: true } | { unauthenticated: true } | { headOnly: true } | null> {
      const pageViews = viewIds.map((id) => views.get(id));
      if (pageViews.some((v) => !v)) return null;
      // Sprint 8: a caller that already resolved the session passes it (one lookup per page).
      protectCookies(cookieHeader);
      addSessionCookieCredential(cookieHeader);
      const session = resolved === undefined ? await resolveSession(cookieHeader) : resolved;
      if (resolved !== undefined) protectActiveSession(resolved);
      if (session) {
        if (!pageViews.every((v) => v?.public || session.userId)) return null;
        // Sprint 12 (SEC-S12): every mounted view's load policy (roles), before any load runs.
        for (const v of pageViews) if (v?.mayLoad && !(await v.mayLoad(session))) return { forbidden: true };
        return { session };
      }
      if (!pageViews.every((v) => v?.public) || !startSession) return null;
      // The owner's boundary (decision set 7, item 4): under gateway identity a HEAD request never opens a session.
      // The caller answers it with the page's head as it is for everyone; nothing is started, counted or loaded.
      if (gated && req?.method === 'HEAD') return { headOnly: true };
      // Sprint 11 (RT-2): anonymous sessions started per address are limited.
      if (address !== undefined) {
        const group = typeof address === 'string' ? addressGroup(address) : addressKey(address);
        const start = await sessionStarts.take(`n:${group}`);
        if (!start.ok) return { limited: start.retryAfterMs };
      }
      const opened = await openVisitor(req ?? null);
      if (!opened.ok) return opened.status === 503 ? { unavailable: true } : { unauthenticated: true };
      // ADR-065 §24: `open` when the session is provisional: the caller puts it on the request's ledger (holdOpen),
      // and the response gate delivers its cookie or closes it. `undo` is `open.close`.
      return { session: opened.session, setCookie: opened.setCookie, ...(opened.open ? { open: opened.open, undo: opened.undo } : {}) };
    },

    /**
     * The DynamicState of one view for a session, with a fresh viewToken (same checks as GET
     * /_luxel/view), and (Sprint 7) the fill data only the page shows.
     */
    async viewState(session: GatewaySession, viewId: string, options: { hold?: boolean; signal?: AbortSignal } = {}) {
      const view = views.get(viewId);
      if (!view || (!view.public && !session.userId) || (view.mayLoad && !(await view.mayLoad(session)))) throw new Error(`view ${viewId} is not available to this session`);
      // ADR-073 decisions 5 and 6: a document may hold the pending values of its load (they arrive in the read that
      // follows it) only when answers in parts are on and the view can ask for them; else the state is whole.
      const manifest = manifestOf(viewId);
      const hold = options.hold === true && parts.stream && manifest !== undefined && hasLoadAgain(manifest);
      const loaded = await view.load(adapterSession(session), hold ? { hold: true, max: parts.max } : options.signal ? { ...wholeLoad, signal: options.signal } : wholeLoad);
      const { stateVersion, zones, fill } = loaded;
      const body = { vsa: PROTOCOL_VERSION, type: 'DynamicState' as const, viewId, stateVersion, viewToken: mint(session, viewId), zones };
      const state = checkedViewState(body);
      withinBounds(viewId, state.zones);
      // What the adapter lists as pending is read once and checked: zones of this view that may be pending, each
      // once, and empty in this state. Anything else fails the page (an adapter must not leave a zone unexplained).
      let pending: string[] | undefined;
      const listed = ownEventValue(loaded, 'pending');
      if (hold && listed !== undefined) {
        const kinds = new Map((manifest as LoadManifest).zones.map((zone) => [zone.zoneId, zone.kind]));
        const groups = snapshotEventArray(listed, parts.max, (group) => snapshotEventArray(group, LIMITS.maxZones, (zoneId) => String(zoneId)));
        pending = groups.flat();
        const empty = (zone: ZoneState | undefined) => zone !== undefined && Object.keys(zone).length === 1 && (zone.text === '' || (Array.isArray(zone.items) && zone.items.length === 0));
        if (new Set(pending).size !== pending.length || pending.some((zoneId) => !mayBePending(kinds.get(zoneId) ?? '') || !empty(state.zones[zoneId]))) {
          throw new Error(`adapter ${viewId} listed invalid pending zones (a text, an amount or a collection of the view, each once, empty)`);
        }
      } else if (listed !== undefined) throw new Error(`adapter ${viewId} left zones pending in a whole state`);
      return Object.assign(state, fill ? { fill } : {}, pending?.length ? { pending } : {}) as DynamicState & { fill?: FillData; pending?: string[] };
    },

    /**
     * ADR-065 §24 (M-GATE): puts the response gate on a request (luxel-host: every request that passed the identity
     * gate, with the refusal writer of its kind). Nothing is done without the identity hooks.
     */
    guard(req: IncomingMessage, res: ServerResponse, refuse?: (status: 401 | 503, cookies?: readonly string[]) => void): void {
      if (gated) guard(req, res, refuse);
    },
    /** M-GATE: the session the request acts with (the one its response is checked for). */
    carry,
    /** M-GATE: what this request writes next is its identity refusal (not asked again; an open is closed first). */
    refusing(req: IncomingMessage): void {
      const g = guards.get(req);
      if (g) g.refusing = true;
    },
    /** ADR-065 §24 (M-OPEN): the request's ledger entry for a session opened for it (the gate's open, a page's visitor). */
    holdOpen,
    /** S1q: watch a response from the request's start (before any open), so a client that leaves is never missed. */
    watchResponse,
    /** S1o: after an awaited call: whether the open held for this request still holds. */
    stillHeld,
    /** M-GATE: the one check, for a caller that writes more than one part (a streamed page's data chunk). */
    checkBeforeWrite: decide,
    /**
     * M-GATE: after a head was written for a response that goes on in parts (a streamed page): whether the gate let
     * it through. False: it was replaced by the refusal (or its client left) and nothing more may be written.
     */
    headPassed: (req: IncomingMessage): Promise<boolean> => guards.get(req)?.settled ?? Promise.resolve(true),
    /** S1p: whether this request holds an open whose confirmation was not asked yet (its page is buffered, never streamed). */
    isHeld,

    /** Handles /_luxel/* and returns true; any other path returns false untouched. */
    handle(req: IncomingMessage, res: ServerResponse): boolean {
      const path = (req.url ?? '/').split('?')[0] ?? '/';
      if (!path.startsWith(PREFIX)) return false;
      // Without luxel-host around it, a request gets its own scope here (decision (a)).
      if (!requestScope()) return withRequest(() => gateway.handle(req, res), { req });
      addSessionCookieCredential(req.headers.cookie);
      // S1q (finding 6): watched before any store call that may open a session for this request.
      watchResponse(req, res);
      const route = gatewayRoute(path);
      markRoute(route);
      const context = { reqId: requestScope()?.id ?? newRequestId(), started: now(), route };
      // ADR-065 §24 (M-GATE): under gateway identity every response of this request passes the response gate.
      // Under luxel-host, the requests that passed its identity gate (`identityGated`); the others never read a session.
      if (gated && (options.identityGated?.(req) ?? true)) guard(req, res, (status, cookies) => refuseNow(res, { ...context, session: guards.get(req)?.session ?? null }, status, cookies));
      const viewMatch = VIEW_PATH.exec(path);
      const work = viewMatch
        ? handleView(req, res, viewMatch[1] as string, context)
        : path === '/_luxel/event'
          ? handleEvent(req, res, context)
          : path === '/_luxel/logout'
            ? handleLogout(req, res, context)
            : // Sprint 13.5 (A8): an unknown /_luxel/ path reads no session: the address's bucket first.
              addressAllows(req, res, context).then((allowed) => (allowed ? error(res, 404, 'NOT_FOUND', 'No encontrado.', 'none', context) : undefined));
      work.catch((failure: unknown) => {
        log('error', 'luxel.failure', { reqId: context.reqId, route: context.route, method: methodOf(req.method), ...failureFields(failure) });
        if (!res.headersSent) {
          const committed = path === '/_luxel/event' && eventFailureFlag(failure, 'mayHaveWritten');
          if (committed || isResponseRefused(failure)) {
            log('error', 'luxel.response.refused', { ...(committed ? { committed: 'possible' } : {}), reqId: context.reqId, route: context.route });
          }
          const invalid = path === '/_luxel/event' && eventFailureFlag(failure, 'invalidEventOutput');
          const envelope = committed ? EVENT_REFRESH_ENVELOPE : invalid ? INVALID_EVENT_ENVELOPE : INTERNAL_ENVELOPE;
          sendDynamic(res, 500, Buffer.from(envelope), 'application/json; charset=utf-8', API_HEADERS);
        } else {
          res.end();
        }
      });
      return true;
    },
  };
  return gateway;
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
