// Sprint 13.5 (ADR-065): identity from a trusted gateway (`identity.mode: "gateway-jwt"`).
//
// A gateway in front of luxel-host (Envoy Gateway with OIDC, oauth2-proxy, Cloudflare Access) signs the
// person in and forwards a JWT its identity provider issued. luxel-host verifies that JWT on every
// request that uses a session (jwt.ts: signature against the provider's JWKS, issuer, audience and/or
// authorized party, expiry, algorithm), asks the app to map its claims to a principal, has the session
// store (delegated: the app's backend) establish a session for it, and binds that session to the
// token's subject:
//   - the same subject in a renewed token keeps the session (gateways refresh tokens);
//   - no token closes a signed-in session (the request goes on without one, as any visitor's);
//   - an invalid or expired token closes the session and the request is refused (401);
//   - a token of ANOTHER subject with a session's cookie closes that session and is refused (401);
//   - when the key set cannot be fetched, tokens can still verify against keys within the cache lifetime.
// Identity headers a gateway may also send (X-User-*, X-Actor, X-Forwarded-User…) are never read: the
// verified token is the only source of identity. When they arrive without a token they are logged by
// family name, never with their values. No token, claim value or session id is ever logged.
import { createHash, type KeyObject } from 'node:crypto';
import type { IncomingMessage } from 'node:http';
import type { GatewaySession, RequestIdentity } from './gateway.js';
import { checkIdentityConfig, IDENTITY_TOKEN_HEADER_NAMES } from '@luxel-framework/check';
import { createJwksCache, createJwtVerifier, type JwksCache, type JwksState, type JwtAlgorithm, type JwtClaims, type JwtRefusal, type JwtVerifier, MAX_TOKEN_LENGTH } from './jwt.js';
import { createSessionOpener, DEFAULT_CONFIRM_WAIT_MS, type SessionOpen } from './session-open.js';
import { clearedSessionCookie, readSessionCookie, SessionRevokedError, type SessionPrincipal, type SessionRecord, type SessionStore, sessionSetCookie } from './session-store.js';
import { type Logger, safeLogger } from './log.js';
import { addCredential, createRateLimiter, protectSession, type RateLimiter } from './support.js';

/** The request header the gateway forwards the token in. */
export type IdentityTokenHeader = 'authorization' | 'x-forwarded-access-token' | 'cf-access-jwt-assertion';
export const IDENTITY_TOKEN_HEADERS: readonly IdentityTokenHeader[] = IDENTITY_TOKEN_HEADER_NAMES;

/** `identity` in luxel.config (written by `luxel build` into luxel.config.json as it is). */
export interface GatewayJwtIdentityConfig {
  mode: 'gateway-jwt';
  /** The token's `iss`, exactly (e.g. "https://sso.example.com/realms/acme"). */
  issuer: string;
  /** The token's `aud` must hold one of these. Keycloak access tokens often say "account". */
  audience?: string | string[];
  /** The token's `azp` (the client id the token was issued to) must be one of these. */
  authorizedParty?: string | string[];
  /** The provider's key set (https; http only outside production). */
  jwksUrl: string;
  /** Default ["RS256", "ES256"]. Never "none", never HS*. */
  algorithms?: JwtAlgorithm[];
  /** Tolerance on exp, nbf and iat, in seconds (0–300). Default 30. */
  clockSkewSeconds?: number;
  /** Claims that must be present in every token (names only). */
  requiredClaims?: string[];
  /**
   * Where the gateway puts the token: "authorization" (`Authorization: Bearer <jwt>`, default; Envoy's
   * forwardAccessToken), "x-forwarded-access-token" (oauth2-proxy) or "cf-access-jwt-assertion"
   * (Cloudflare Access).
   */
  tokenHeader?: IdentityTokenHeader;
  /** How long a fetched key set is used, in seconds (60–86 400). Default 600. */
  jwksCacheSeconds?: number;
  /** The minimum interval for unknown-kid refreshes of a healthy set, in seconds (1–3 600). Default 30. */
  jwksMinRefreshSeconds?: number;
  /**
   * Sprint 13.5 (owner's decisions of 2026-12-04 §1): `jwksUrl` is a Kubernetes service address inside the cluster,
   * fetched over plain http (e.g. "http://keycloak.oauth.svc.cluster.local:8080/realms/…/certs") while `issuer` is the
   * provider's public https address. Required for an http `jwksUrl` in production, and accepted only for an http URL
   * whose host ends in ".svc" or ".svc.cluster.local". Whoever can alter that traffic can sign in as anyone: use it
   * only where the cluster network is trusted (or encrypted by a mesh).
   */
  jwksHttpInCluster?: boolean;
  /**
   * Sprint 12.6 E5 (item 19): the gateway's own sign-out path on this origin (Envoy Gateway's `logoutPath`, e.g.
   * "/logout"; oauth2-proxy's "/oauth2/sign_out"; Cloudflare Access's "/cdn-cgi/access/logout"). The answer to a
   * `<Logout>` form redirects there after luxel-host ended the Luxel session, instead of to the `<Logout>`'s public
   * view. One plain absolute path: no scheme, host, query or fragment.
   */
  signOutPath?: string;
}

export type IdentityConfig = GatewayJwtIdentityConfig;

/** The configuration with its defaults applied and every list normalized. */
export interface ResolvedIdentityConfig {
  mode: 'gateway-jwt';
  issuer: string;
  audience: readonly string[];
  authorizedParty: readonly string[];
  jwksUrl: string;
  algorithms: readonly JwtAlgorithm[];
  clockSkewSeconds: number;
  requiredClaims: readonly string[];
  tokenHeader: IdentityTokenHeader;
  jwksCacheSeconds: number;
  jwksMinRefreshSeconds: number;
  jwksHttpInCluster: boolean;
  signOutPath?: string;
}

/**
 * Reads `identity` from the host config. Throws an Error that names the field and the rule, never a
 * value (so a start-up refusal prints nothing of the configuration).
 *
 * S1t (ADR-065 §24, class C): the rules are `checkIdentityConfig` of @luxel-framework/check, the very ones
 * `luxel build` runs on the copy it writes into luxel.config.json: what this refuses at start, the build refused
 * before anything was written.
 */
export function parseIdentityConfig(value: unknown, env: { production: boolean }): ResolvedIdentityConfig {
  return checkIdentityConfig(value, env);
}

/* ------------------------------------------------------------------ */
/* The request                                                         */
/* ------------------------------------------------------------------ */

/**
 * The token in the configured header: absent (no header), or present. A present header that does not
 * hold one well-formed token (another scheme, two values joined, empty, the field sent twice) gives
 * `token: null`, which is refused like an invalid token: a gateway that sends the header always sends
 * one token in it. Node keeps only the first of two Authorization fields, so the raw fields are counted.
 */
export function readIdentityToken(req: IncomingMessage, header: IdentityTokenHeader): { present: false } | { present: true; token: string | null } {
  const raw = req.headers[header];
  if (raw === undefined) return { present: false };
  let fields = 0;
  const names = req.rawHeaders ?? [];
  for (let i = 0; i < names.length; i += 2) if ((names[i] as string).toLowerCase() === header) fields += 1;
  if (fields > 1) return { present: true, token: null };
  const value = Array.isArray(raw) ? null : raw;
  if (value === null || value.length > MAX_TOKEN_LENGTH + 16) return { present: true, token: null };
  if (header === 'authorization') {
    const bearer = /^Bearer +([A-Za-z0-9._-]+)$/i.exec(value);
    return { present: true, token: bearer ? (bearer[1] as string) : null };
  }
  return { present: true, token: /^[A-Za-z0-9._-]+$/.test(value) ? value : null };
}

/**
 * Identity headers that are never trusted, by family. The labels are constants: what is logged is a
 * label, never a header's name as received (it could carry anything) and never its value.
 */
const UNTRUSTED: readonly [RegExp, string][] = [
  [/^x-user(-|$)/, 'x-user-*'],
  [/^x-actor(-|$)/, 'x-actor'],
  [/^x-forwarded-(user|email|preferred-username|groups)$/, 'x-forwarded-user'],
  [/^x-auth-request-/, 'x-auth-request-*'],
  [/^(x-)?remote-user$/, 'remote-user'],
  [/^x-(email|userid|principal)$/, 'x-principal'],
  [/^cf-access-authenticated-user-email$/, 'cf-access-authenticated-user-email'],
];

/** The families of untrusted identity headers in the request (the other token headers included). */
export function untrustedIdentityHeaders(req: IncomingMessage, tokenHeader: IdentityTokenHeader): string[] {
  const found = new Set<string>();
  for (const name of Object.keys(req.headers)) {
    for (const [pattern, label] of UNTRUSTED) if (pattern.test(name)) found.add(label);
    // S1l: a credential header other than the configured one (Authorization included, when another header carries the
    // token) is an unverified identity too: reported, and the request gets no session of any kind.
    if (name !== tokenHeader && (name === 'authorization' || name === 'x-forwarded-access-token' || name === 'cf-access-jwt-assertion')) found.add(name);
  }
  return [...found].sort();
}

/** What a session is bound to: the token's issuer and subject, hashed (kept in the principal). */
export const identityKey = (issuer: string, subject: string): string => createHash('sha256').update(`luxel-identity:${issuer}\n${subject}`).digest('base64url');

/* ------------------------------------------------------------------ */
/* The app's mapping                                                   */
/* ------------------------------------------------------------------ */

/** The claims of the verified token, as the app's mapping receives them. */
export type IdentityClaims = JwtClaims;

/**
 * Exported by the app's bindings module as `identityPrincipal` (see `Bindings`): turns the verified
 * claims into the session's principal (user id, roles, display name), or null to refuse this identity
 * (the request answers 403 and no session is opened). Called once per new session, never per request.
 * The function never reads a request header: it receives only what was verified.
 */
export type IdentityPrincipalFn = (claims: Readonly<IdentityClaims>) => SessionPrincipal | null | Promise<SessionPrincipal | null>;

/** For a bindings module written in TypeScript: `export const identityPrincipal = defineIdentityPrincipal((claims) => …)`. */
export const defineIdentityPrincipal = (fn: IdentityPrincipalFn): IdentityPrincipalFn => fn;

function checkedPrincipal(value: unknown): SessionPrincipal {
  const p = value as SessionPrincipal;
  const ok =
    p &&
    typeof p === 'object' &&
    typeof p.userId === 'string' &&
    p.userId !== '' &&
    p.userId.length <= 256 &&
    (p.roles === undefined || (Array.isArray(p.roles) && p.roles.length <= 64 && p.roles.every((r) => typeof r === 'string' && r !== '' && r.length <= 128))) &&
    (p.displayName === undefined || (typeof p.displayName === 'string' && p.displayName.length <= 256));
  if (!ok) throw new Error('identityPrincipal: the principal must be { userId: string (1–256), roles?: string[] (at most 64), displayName?: string } or null');
  return { userId: p.userId, ...(p.roles ? { roles: [...p.roles] } : {}), ...(p.displayName ? { displayName: p.displayName } : {}) };
}

/* ------------------------------------------------------------------ */
/* The gate                                                            */
/* ------------------------------------------------------------------ */

export type IdentityOutcome =
  /**
   * Go on with this session (null: no session). `setCookie`: set it on the answer. `noSession` (S1k): the request
   * carried identity headers without a verified token: it gets no session of any kind (no visitor session is
   * opened for it either).
   */
  /**
   * `open` (ADR-065 §24, M-OPEN): the session was opened for this request and is PROVISIONAL. Whoever writes the
   * response confirms it (`open.confirm()`, awaited BEFORE anything of the response that carries `setCookie` is
   * written, and followed by the request's check once more) or closes it (`open.close()`, awaited before any other
   * response; `open.end()` once the confirmation was asked). `undo` is `open.close`.
   */
  | { ok: true; session: GatewaySession | null; setCookie?: string; noSession?: true; open?: SessionOpen; undo?: () => Promise<void> }
  /** Refuse the request; `setCookie` clears a session that was closed. */
  | { ok: false; status: 401 | 403 | 429 | 503; retryAfterMs?: number; setCookie?: string };

export interface GatewayIdentityOptions {
  config: ResolvedIdentityConfig;
  store: SessionStore;
  principal: IdentityPrincipalFn;
  logger: Logger;
  fetch?: typeof fetch;
  now?: () => number;
  /** Overrides key-set timing independently of token and session timestamps. */
  jwksNow?: () => number;
  /** New sessions per subject. Default in memory: a burst of 30, then one every 2 s. */
  establishLimiter?: RateLimiter;
  /**
   * S1p (ADR-065 §21): reads the session inside an event's transaction with its row locked (PostgreSQL: FOR SHARE), so
   * a revocation or a close (which take a conflicting lock) cannot commit between the check and the event's commit.
   * luxel-host gives it when the bindings declare `sessionsInEventTransaction` (the session store and the event store
   * on the same database).
   */
  resolveLocked?: (tx: unknown, id: string, options?: { lock?: boolean }) => Promise<SessionRecord | null>;
  /**
   * ADR-065 §24 (M-OPEN): how long a session opened for a request lives without the confirmation of its delivery
   * (default 30 s), and how far the clocks that judge that deadline may differ (default 5 s).
   */
  deliveryLifetimeMs?: number;
  clockMarginMs?: number;
  /** S1u: how long a held response waits for the confirmation of the session opened for its request (default 5 s). */
  confirmWaitMs?: number;
  /**
   * 0.2.0-beta.1 (B3, ADR-065 §26): open every session SEALED (`OpenOptions.sealed`). Given by luxel-host together
   * with the gateway's `unsealSession`, for a store that has `unseal`: whoever seals an open must unseal it.
   */
  sealOpens?: boolean;
  /**
   * The owner's boundary (set 7, item 5): the wait before the second call of the close of an existing session (the
   * wait before the third is four times as long). Default 50 ms.
   */
  closeRetryMs?: number;
  /**
   * S1-A (set 7, item 5; S1v major): the deadline of the close of an existing session, from its first call: every
   * store call of the close (its `logout` calls, the waits between them and its `abandon`) is awaited until it settles
   * or this has passed, whichever comes first; a call still unanswered then counts as not acknowledged. Default: the
   * wait for a confirmation (`confirmWaitMs`, 5 s; luxel-host: `LUXEL_OPEN_CONFIRM_MS`), the bound a request already
   * waits on a store call before it is refused.
   */
  closeWaitMs?: number;
}

/** How often the store is asked to close an existing session before the request fails closed (ADR-065 §13). */
export const SESSION_CLOSE_ATTEMPTS = 3;
const DEFAULT_CLOSE_RETRY_MS = 50;

export interface GatewayIdentity {
  /**
   * Verifies the request's token and resolves its session. `establish: false` (the sign-out route):
   * no new session is opened for a token without one.
   */
  /**
   * `failClosed` (S1 review round 3, events): during a key set outage the request is refused with the
   * generic 503 even when it carries no token (a public form's write never runs while nothing can be judged).
   */
  /**
   * `beforeOpen` (S1 + A8, ADR-065 §15): asked once, after the token verified and before the gate does any store work
   * to open a session for a request that has none (the host takes the address's rate-limit token there). A refusal
   * answers 429 and nothing is opened.
   */
  /**
   * `onOpen` (ADR-065 §24, M-OPEN): receives the open before the store is called (the request's ledger), so a
   * client that leaves while the store answers is seen by whoever watches the response.
   */
  /**
   * The owner's boundary (decision set 7 of 2026-12-04, item 4): a HEAD request never opens a session, whatever
   * `establish` says: it goes on with the session it carries, or with none.
   */
  gate(req: IncomingMessage, options?: { establish?: boolean; failClosed?: boolean; beforeOpen?: () => Promise<{ ok: true } | { ok: false; retryAfterMs: number }>; onOpen?: (open: SessionOpen) => void }): Promise<IdentityOutcome>;
  /** Fetches the key set once (start-up); a failure is logged and denies requests until a fetch works. */
  warm(): Promise<void>;
  /** Reports the current key-set state and starts any due retry in the background. */
  jwksHealth(): JwksState;
  /**
   * S1 review round 1: the session an event is about to act with, checked again right before the
   * handler runs (after the body was read, which can take long): the request's token still verifies
   * (not expired since the gate), and the store still holds the session, bound to that token's
   * subject. Otherwise the event is refused (the session ends when its token is no longer valid).
   */
  recheck(req: IncomingMessage, session: GatewaySession): Promise<{ ok: true } | { ok: false; status: 401 | 503; setCookie?: string }>;
  /**
   * S1 review round 2: whether the session is still open in the store, for the same user. The adapter
   * asks it last, inside its transaction, right before the app's handler (`ViewEvent.sessionLive`).
   */
  live(req: IncomingMessage, session: GatewaySession | null, tx?: unknown, options?: { readOnly?: boolean; provisional?: boolean; timeoutMs?: number }): Promise<boolean>;
  /**
   * The owner's boundary (set 7, item 5): the cookie that clears the session cookie, when a refusal of this request
   * tried to close the session it carried and the store did not acknowledge it after the retries (the request
   * failed closed); undefined otherwise. Never for the request's own provisional session (its id was delivered to
   * nobody, and its refusal carries no cookie: set 7, item 3). The host and the gateway's refusal writer add it to the
   * refusal they write for the request.
   */
  clearing(req: IncomingMessage): string | undefined;
  /**
   * S1-A (set 7, item 5): ends the session a request carries because the request asked for it (a sign-out, an event
   * that signs out): the same bounded close as for a refusal (the store's `logout` up to SESSION_CLOSE_ATTEMPTS times
   * within `closeWaitMs`, then its `abandon`, once). Resolves the cookie that clears the session cookie. Rejects with
   * a fixed error when the close was not acknowledged (the request fails closed; when the session may still be in the
   * store, `clearing(req)` gives the cookie for the refusal: also when a key set outage cut its retries short) or
   * during a key set outage that began before its first call (nothing is asked of the store, nothing to clear).
   */
  end(req: IncomingMessage, session: GatewaySession): Promise<string>;
  /** True when no set is held within its cache lifetime. No session ends while the set is unusable. */
  frozen(): boolean;
  /**
   * ADR-065 §24 (M-CRED): the one credential check, for a request the gate let through. Synchronous: it awaits
   * nothing, so it is asked after every awaited call and immediately before a write. `unavailable`: the key set held
   * now cannot be used (the generic 503; nothing is judged, opened, used, ended or confirmed). `invalid`: the token
   * the gate verified for the request is past `exp` plus the skew, or the set no longer holds, under its `kid`, the
   * very key that verified it (the generic 401). A request without a token has nothing that can expire and is still
   * refused during an outage. A request that carries a token the gate never verified is `invalid`.
   */
  credential(req: IncomingMessage): CredentialAnswer;
}

/** M-CRED's three answers. */
export type CredentialAnswer = 'holds' | 'unavailable' | 'invalid';

const toGateway = (record: SessionRecord): GatewaySession => {
  const p = record.principal;
  return { id: record.id, userId: p?.userId ?? null, csrfToken: record.csrfToken, ...(p?.roles ? { roles: p.roles } : {}), ...(p?.displayName ? { displayName: p.displayName } : {}) } as GatewaySession;
};

const deepFreeze = <T>(value: T): T => {
  if (value && typeof value === 'object') {
    for (const inner of Object.values(value as Record<string, unknown>)) deepFreeze(inner);
    Object.freeze(value);
  }
  return value;
};

/**
 * Sprint 13.5 (the an internal platform pilot's needs, owner's decisions of 2026-12-04 §1): the request's verified token on the
 * session the gate hands on, for the app's handlers (`ctx.session.identity`). Not enumerable, so a serialized
 * session never carries it; a copy of the claims, frozen.
 */
const withIdentity = (session: GatewaySession, token: string, claims: JwtClaims): GatewaySession => {
  const identity: RequestIdentity = Object.freeze({ subject: claims.sub, ...(typeof claims['email'] === 'string' ? { email: claims['email'] } : {}), token, claims: deepFreeze(structuredClone({ ...claims })) });
  Object.defineProperty(session, 'identity', { value: identity, enumerable: false });
  return session;
};

export function createGatewayIdentity(options: GatewayIdentityOptions): GatewayIdentity {
  const { config, store } = options;
  const log = safeLogger(options.logger);
  // S1k (ADR-065 §16): a revocation that overlaps an open must be seen whatever the store's records say.
  if (typeof store.revocationEpoch !== 'function') throw new Error(`identity.mode "gateway-jwt" needs a session store with revocationEpoch (the "${store.kind}" store has none): a revocation racing with an open could not be made effective`);
  const revocationEpoch = (userId: string): Promise<number> => (store.revocationEpoch as (u: string) => Promise<number>)(userId);
  // S1m (ADR-065 §18): an undo must also stop an open whose answer was lost and that is still pending.
  if (typeof store.abandon !== 'function') throw new Error(`identity.mode "gateway-jwt" needs a session store with abandon (the "${store.kind}" store has none): an open that lands after its undo could not be refused`);
  const abandon = (id: string): Promise<void> => (store.abandon as (i: string) => Promise<void>)(id);
  // ADR-065 §24 (M-OPEN): every open is PROVISIONAL (it ends by itself at its deadline, and only the request that
  // opened it resolves it) until the store confirms it, which the response gate asks before anything of the response
  // that delivers its cookie is written (S1u). A store that cannot do that cannot be used in this mode.
  if (typeof store.confirm !== 'function') throw new Error(`identity.mode "gateway-jwt" needs a session store with confirm (the "${store.kind}" store has none; a delegated backend needs the "confirm" operation): a session whose cookie was never delivered could not be made to end by itself`);
  const confirm = (id: string): Promise<boolean> => (store.confirm as (i: string) => Promise<boolean>)(id);
  const now = options.now ?? Date.now;
  const closeRetryMs = options.closeRetryMs ?? DEFAULT_CLOSE_RETRY_MS;
  if (!Number.isSafeInteger(closeRetryMs) || closeRetryMs < 0) throw new Error('identity: the wait between two calls of a close is a number of milliseconds, zero or more');
  const closeWaitMs = options.closeWaitMs ?? options.confirmWaitMs ?? DEFAULT_CONFIRM_WAIT_MS;
  if (!Number.isSafeInteger(closeWaitMs) || closeWaitMs <= 0) throw new Error('identity: the deadline of a close is a positive number of milliseconds');
  /** Set 7, item 5: the requests whose refusal could not close the session they carried (they failed closed). */
  const unclosed = new WeakSet<IncomingMessage>();
  const opener = createSessionOpener({
    now,
    ...(options.deliveryLifetimeMs === undefined ? {} : { lifetimeMs: options.deliveryLifetimeMs }),
    ...(options.clockMarginMs === undefined ? {} : { marginMs: options.clockMarginMs }),
    ...(options.confirmWaitMs === undefined ? {} : { confirmWaitMs: options.confirmWaitMs }),
    log,
    label: 'luxel.identity.session',
  });
  const jwks: JwksCache = createJwksCache({
    url: config.jwksUrl,
    ...(options.fetch ? { fetch: options.fetch } : {}),
    now: options.jwksNow ?? now,
    maxAgeMs: config.jwksCacheSeconds * 1000,
    minRefreshMs: config.jwksMinRefreshSeconds * 1000,
    onError: (reason) => log('error', 'luxel.identity.jwks', { reason }),
  });
  const verifier: JwtVerifier = createJwtVerifier({
    issuer: config.issuer,
    audience: config.audience,
    authorizedParty: config.authorizedParty,
    algorithms: config.algorithms,
    clockSkewSeconds: config.clockSkewSeconds,
    requiredClaims: config.requiredClaims,
    keys: jwks,
    now,
  });
  // Keys are created only after a token verified; the map is bounded all the same (S1 review).
  const establishLimiter = options.establishLimiter ?? createRateLimiter({ capacity: 30, refillPerSecond: 0.5, maxKeys: 10_000 });
  const skewMs = config.clockSkewSeconds * 1000;
  /**
   * S1 review round 4: the same checks against the key set held now, never fetching (a cache hit still needs
   * the very key that verified). Used inside an event's transaction, where no network call is made.
   */
  const nowVerifier: JwtVerifier = createJwtVerifier({
    issuer: config.issuer,
    audience: config.audience,
    authorizedParty: config.authorizedParty,
    algorithms: config.algorithms,
    clockSkewSeconds: config.clockSkewSeconds,
    requiredClaims: config.requiredClaims,
    keys: { key: (kid, alg) => jwks.keyNow(kid, alg), available: async () => jwks.usableNow() },
    now,
    cacheMax: 1000,
  });
  /**
   * ADR-065 §24 (M-CRED): what was verified for a request: a token (with the key that checked it and the subject it
   * names), or null when the request carried none. Recorded by the gate when it lets a request through, and by `live`
   * for a caller that arrives without the gate's verification.
   */
  type Credential = { expiresAt: number; kid: string; alg: JwtAlgorithm; key: KeyObject; subject: string } | null;
  const credentials = new WeakMap<IncomingMessage, Credential>();
  /**
   * M-CRED: the one credential check. It awaits nothing. The outage is its first question; then the token's time
   * (with the skew) and the very key that verified it, in the set held now (S1 review round 5).
   */
  const judge = (credential: Credential): CredentialAnswer => {
    if (!jwks.usableNow()) return 'unavailable';
    if (credential === null) return 'holds';
    if (now() >= credential.expiresAt + skewMs) return 'invalid';
    const found = jwks.heldKey(credential.kid, credential.alg);
    if (!found.ok) return found.reason === 'unavailable' ? 'unavailable' : 'invalid';
    return found.key.equals(credential.key) ? 'holds' : 'invalid';
  };
  const credentialOf = (verified: { claims: JwtClaims; expiresAt: number; kid: string; alg: JwtAlgorithm; key: KeyObject }): Credential => ({
    expiresAt: verified.expiresAt,
    kid: verified.kid,
    alg: verified.alg,
    key: verified.key,
    subject: identityKey(verified.claims.iss, verified.claims.sub),
  });
  /**
   * M-SECRET: screen the verified JWT and its signature. In a compact JWT the signature is the third segment.
   */
  const known = (token: string): void => addCredential(token, token.split('.').slice(2, 3));
  /** Whether a verified token still holds (M-CRED, synchronous). */
  const stillHolds = (verified: { expiresAt: number; kid: string; alg: JwtAlgorithm; key: KeyObject }): boolean => judge({ ...verified, subject: '' }) === 'holds';
  /**
   * A credential that stopped holding after it was verified: during an outage the generic 503 and nothing is
   * touched; otherwise 401, and a signed-in session it carried ends (as for any token that no longer holds).
   */
  const refusedLate = async (record: SessionRecord | null) => {
    if (!jwks.usableNow()) return unavailable();
    if (record?.principal) return { ok: false as const, status: 401 as const, setCookie: await closeSession(record, 'late') };
    return { ok: false as const, status: 401 as const };
  };
  /** The key set cannot be fetched: refused, generic, and no session is touched. */
  const unavailable = () => {
    log('error', 'luxel.identity.refused', { reason: 'unavailable' });
    return { ok: false as const, status: 503 as const };
  };
  /**
   * Set 7, item 5: the close of the carried session failed after its retries: the generic 503. The cookie is
   * cleared unless the session was ended the other way (abandoned).
   */
  const failedClosed = (req: IncomingMessage, failure: CloseFailed) => {
    log('error', 'luxel.identity.refused', { reason: 'close-failed' });
    if (failure.ended) return { ok: false as const, status: 503 as const };
    unclosed.add(req);
    return { ok: false as const, status: 503 as const, setCookie: clearedSessionCookie() };
  };
  /** No session is ended during a key set outage: asked in the turn of every store call that ends one. */
  const noOutage = () => {
    if (!jwks.usableNow()) throw new OutageAtClose();
  };
  /**
   * S1-A (S1v major): one store call of a close, awaited until it settles or the close's deadline (`until`, on the
   * monotonic clock) has passed: `late` then, and the call's own answer, whenever it comes, changes nothing (its
   * rejection is taken here, never unhandled). The call is made by the caller, in its own turn.
   */
  const settled = (call: () => Promise<unknown>, until: number): Promise<'acknowledged' | 'failed' | 'late'> => {
    let started: Promise<unknown>;
    try {
      started = call();
    } catch (failure) {
      started = Promise.reject(failure);
    }
    return new Promise((resolve) => {
      const timer = setTimeout(() => resolve('late'), Math.max(0, until - performance.now()));
      started.then(
        () => {
          clearTimeout(timer);
          resolve('acknowledged');
        },
        () => {
          clearTimeout(timer);
          resolve('failed');
        },
      );
    });
  };
  /**
   * Ends an EXISTING session because a request with it was refused (no token, a token that no longer holds, another
   * subject's token, an unbound session, a principal the app refuses), or because the request asked for it (`end`).
   *
   * The owner's boundary (decision set 7, item 5): the store's `logout` is asked up to SESSION_CLOSE_ATTEMPTS times
   * (the waits between the calls grow from `closeRetryMs`). When none is acknowledged, the store's other way to end
   * a session is tried once (`abandon`: the id becomes a tombstone), and then, acknowledged or not, the request
   * FAILS CLOSED (`CloseFailed`): the generic 503 and no data. When the abandon was not acknowledged either, the
   * session may still be in the store (GAPS): the answer CLEARS THE COOKIE, and every later request with that session
   * and anything but its own subject's valid token meets this same close. When the abandon was acknowledged the
   * session is ended, and the failed close is all the answer says (no cookie: the old one resolves nothing).
   *
   * S1-A (S1v major): BOUNDED in time as well as in calls. The whole close (every call, and the waits between them)
   * ends by its deadline, `closeWaitMs` after its first call: a call that has not answered by then is not
   * acknowledged, and no further `logout` is sent. The abandon is always sent (once), and awaited only until the same
   * deadline. So a store that hangs holds the request for `closeWaitMs` at most, and the request then fails closed
   * like for a store that refuses.
   *
   * S1-A (round 1 blocker): a key set outage before the first call is `OutageAtClose` (nothing was asked); one that
   * begins after a call was sent and not acknowledged stops the close (no further call, no abandon) and is a failed
   * close (`CloseFailed`, not ended): the session may still be in the store, so its cookie is cleared.
   */
  const closeSession = async (record: Pick<SessionRecord, 'id'>, reason: string): Promise<string> => {
    const until = performance.now() + closeWaitMs;
    let calls = 0;
    let late = false;
    /** S1-A (round 1 blocker): an outage began after a call was sent and not acknowledged: no further call. */
    let outage = false;
    for (;;) {
      // S1 review round 5: never during an outage, however the refusal was reached (a fetch may have failed while
      // this request was being judged): the whole request then answers the generic 503 (OutageAtClose). Asked in
      // the turn of the call: nothing is awaited between this check and it.
      // S1-A (round 1 blocker): once a call was sent and not acknowledged, an outage stops the close (nothing more
      // is asked of the store) and the close FAILED (set 7, item 5): the session may still be in the store, so the
      // request fails closed with its cookie cleared, as when the retries are exhausted.
      if (calls > 0 && !jwks.usableNow()) {
        outage = true;
        break;
      }
      noOutage();
      calls += 1;
      const outcome = await settled(() => store.logout(record.id), until);
      if (outcome === 'acknowledged') {
        log('info', 'luxel.identity.session.closed', { reason });
        return clearedSessionCookie();
      }
      late = outcome === 'late';
      if (late || calls >= SESSION_CLOSE_ATTEMPTS) break;
      // A wait that would reach the deadline is not started: no call is sent with no time left to answer it.
      const wait = closeRetryMs * 4 ** (calls - 1);
      if (wait >= until - performance.now()) {
        late = true;
        break;
      }
      await new Promise<void>((done) => setTimeout(done, wait));
      // S1-A (final review, minor 2): the wait may wake late (event-loop delay): no retry starts after the deadline.
      if (performance.now() >= until) {
        late = true;
        break;
      }
    }
    // The abandon, once, within what is left of the deadline (nothing left: sent, and not acknowledged here); never
    // during an outage (asked in the turn of the call).
    if (!jwks.usableNow()) outage = true;
    const abandoned = !outage && (await settled(() => abandon(record.id), until)) === 'acknowledged';
    log('error', 'luxel.identity.session.close', { reason, calls, late, outage, abandoned });
    throw new CloseFailed(abandoned);
  };
  /**
   * The store's read of the session a request carries (its cookie's, or the one it acts with). S1u: a provisional
   * session (opened for a request, not confirmed yet) is read only when asked so, which only the request that opened
   * it does; for every other request it does not exist. B3: `timeoutMs`, the remaining delivery time of the response
   * gate's final read, is passed on to the store (only with `provisional`: the read of the request's own open).
   */
  /** B3: what is left of a budget of `ms` started at `from` (performance.now()); none left: the read is not made. */
  const leftOf = (ms: number, from: number): number => {
    const left = Math.floor(ms - (performance.now() - from));
    if (left <= 0) throw new Error('the final read outlived its budget');
    return left;
  };
  const carried = (id: string, read?: { provisional?: boolean; timeoutMs?: number | undefined }): Promise<SessionRecord | null> =>
    read?.provisional ? store.resolve(id, { provisional: true, ...(read.timeoutMs === undefined ? {} : { timeoutMs: read.timeoutMs }) }) : store.resolve(id);


  const methods: Omit<GatewayIdentity, 'frozen' | 'credential' | 'clearing' | 'end'> = {
    async warm() {
      if (!(await jwks.refresh())) log('error', 'luxel.identity.jwks', { reason: 'start-up-fetch' });
    },
    jwksHealth() {
      const state = jwks.state();
      void jwks.available().catch(() => {});
      return state;
    },
    async gate(req, gateOptions = {}) {
      // The owner's boundary (set 7, item 4): a HEAD request never opens a session.
      const establish = (gateOptions.establish ?? true) && req.method !== 'HEAD';
      // With no usable key set, every request through the gate is refused with a generic 503. Public
      // files, /healthz and static public views do not pass the gate.
      if (!(await jwks.available())) return unavailable();
      const read = readIdentityToken(req, config.tokenHeader);
      const cookieId = readSessionCookie(req.headers.cookie);
      if (cookieId) protectSession(cookieId);

      if (!read.present) {
        // M-CRED: this request carries no token (nothing that can expire; the outage is still asked).
        credentials.set(req, null);
        const untrusted = untrustedIdentityHeaders(req, config.tokenHeader);
        if (untrusted.length) log('warn', 'luxel.identity.untrusted-headers', { headers: untrusted.join(',') });
        const record = cookieId ? await carried(cookieId) : null;
        // A signed-in session needs the token on every request: without it the session ends here,
        // except during a key set outage, when no request ends a session (S1 review round 2).
        // S1k: identity headers without a verified token: no session of any kind (ADR-065 §16).
        const noSession = untrusted.length > 0 ? ({ noSession: true } as const) : {};
        if (record?.principal) {
          if (!(await jwks.available())) return unavailable();
          return { ok: true, session: null, setCookie: await closeSession(record, 'no-token'), ...noSession };
        }
        // S1 review round 10 (owner's boundary, 2026-12-04): the key set again after the lookup, before a visitor's
        // session is handed on (a refresh may have failed while the store answered). Nothing is awaited after it.
        if (cookieId && !jwks.usableNow()) return unavailable();
        if (untrusted.length > 0) return { ok: true, session: null, noSession: true };
        return { ok: true, session: record ? toGateway(record) : null };
      }
      // A header that holds no usable token is refused without the verifier: during an outage it gets the
      // generic 503 too, so it cannot end a session (S1 review round 2; the verifier does the same for
      // tokens it refuses before any key lookup).
      if (!(await jwks.available())) return unavailable();

      const verified = read.token === null ? ({ ok: false, reason: 'malformed' } as const) : await verifier.verify(read.token);
      // S1o (ADR-065 §20): a token is the request's credential once it VERIFIED: from here on it is never logged or sent.
      if (verified?.ok && read.token) known(read.token);
      if (!verified.ok) {
        const reason: JwtRefusal = verified.reason;
        if (reason === 'unavailable') {
          // Fail closed, with no effect on any session (the provider may come back).
          log('error', 'luxel.identity.refused', { reason });
          return { ok: false, status: 503 };
        }
        log('warn', 'luxel.identity.refused', { reason });
        const record = cookieId ? await carried(cookieId) : null;
        return { ok: false, status: 401, ...(record ? { setCookie: await closeSession(record, `token-${reason}`) } : {}) };
      }

      const claims = verified.claims;
      const key = identityKey(claims.iss, claims.sub);
      // M-CRED: what the gate verified for this request (the token's time, and the key that checked it).
      credentials.set(req, credentialOf(verified));
      // S1 review round 4: asked after every await that follows the verification (a store or a mapping may take
      // longer than the token lives, or a fetch may fail meanwhile). Synchronous (M-CRED).
      const holds = () => stillHolds(verified);
      // S1l (ADR-065 §17): after EVERY awaited call on the opening path (a store, a limiter, the app's mapping), the
      // credential and the key set are asked again before the next one starts, so the window is one call. null: go on.
      const fresh = async () => (holds() ? null : await refusedLate(null));
      const record = cookieId ? await carried(cookieId) : null;
      const bound = record?.principal?.identityKey;
      if (record && bound === key) return holds() ? { ok: true, session: withIdentity(toGateway(record), read.token as string, claims) } : await refusedLate(record);
      if (record && bound !== undefined) {
        // Another subject's token with this session's cookie: the session ends and nothing is served.
        log('warn', 'luxel.identity.refused', { reason: 'another-subject' });
        return { ok: false, status: 401, setCookie: await closeSession(record, 'another-subject') };
      }
      if (record?.principal) {
        // Signed in but not bound to any subject (a session from before this mode, or a store that lost
        // the binding): never used with a token. A page replaces it below; elsewhere it ends here.
        if (!establish) {
          log('warn', 'luxel.identity.refused', { reason: 'unbound' });
          return { ok: false, status: 401, setCookie: await closeSession(record, 'unbound') };
        }
      }
      if (!establish) return holds() ? { ok: true, session: record ? withIdentity(toGateway(record), read.token as string, claims) : null } : await refusedLate(null);

      // S1 + A8 (ADR-065 §15; S1k §16): every open is paid from the address's budget before any store work opens it
      // (a visitor's cookie or an unbound session does not exempt it). The credential is asked again before the open.
      if (gateOptions.beforeOpen) {
        const budget = await gateOptions.beforeOpen();
        if (!budget.ok) {
          log('warn', 'luxel.identity.refused', { reason: 'rate-limited-address' });
          return { ok: false, status: 429, retryAfterMs: budget.retryAfterMs };
        }
        const late = await fresh();
        if (late) return late;
      }
      // A new session for this subject (replacing an anonymous one, or a signed-in one not bound to a token).
      const taken = await establishLimiter.take(`id:${key}`);
      if (!taken.ok) {
        log('warn', 'luxel.identity.refused', { reason: 'rate-limited' });
        return { ok: false, status: 429, retryAfterMs: taken.retryAfterMs };
      }
      {
        const late = await fresh();
        if (late) return late;
      }
      let mapped: SessionPrincipal | null;
      try {
        mapped = await options.principal(claims);
      } catch {
        // The app's error may quote claim values: neither it nor its message goes any further.
        log('error', 'luxel.identity.failure', { reason: 'principal-threw' });
        throw new Error('identityPrincipal threw (its message is not logged: it may hold claim values)');
      }
      if (mapped === null) {
        log('warn', 'luxel.identity.refused', { reason: 'principal' });
        return { ok: false, status: 403, ...(record ? { setCookie: await closeSession(record, 'principal') } : {}) };
      }
      const principal: SessionPrincipal = { ...checkedPrincipal(mapped), identityKey: key };
      // S1 review round 6: rotating drops the previous session and opens one: never during an outage, nor for a
      // token that stopped holding while the limiter and the mapping answered.
      if (!jwks.usableNow()) return unavailable();
      if (!holds()) return refusedLate(null);
      // S1 review round 8: a signed-in session not bound to any subject ends first (a refusal: never during an
      // outage); a visitor's session is left as it is (it carries no identity; the browser gets the new cookie and
      // the old id stays a visitor's until it expires). The new session is opened with no previous one, and the
      // credential is asked last, after every store call, so nothing follows that check but the answer.
      if (record?.principal) {
        await closeSession(record, 'unbound');
        // S1 review round 9: the revocation may have waited: the credential again before anything is opened.
        if (!holds()) return refusedLate(null);
      }
      // S1k (ADR-065 §16): the user's revocation counter before the open.
      const epochBefore = await revocationEpoch(principal.userId);
      {
        // S1l: the credential again after the counter's read, immediately before the open.
        const late = await fresh();
        if (late) return late;
      }
      // ADR-065 §24 (M-OPEN): the one open path. The id and its deadline are chosen (and given to the request's
      // ledger) before the store is called; the session is opened PROVISIONAL. This section has one exit that hands
      // the open on (still held: the response gate confirms it or closes it); every other exit (a late refusal, a
      // throw or a rejection of any call in it) closes it before the gate's outcome reaches the host, awaited
      // until the store acknowledges or the deadline has passed.
      return opener.run<IdentityOutcome>(
        { abandon, confirm },
        async (open) => {
          let opened: SessionRecord;
          try {
            // S1l (ADR-065 §17): conditional on the counter read above, atomically with any revocation.
            // B3 (ADR-065 §26): sealed when the host says so (the response gate unseals it once it delivers it).
            opened = await store.rotate(null, principal, { id: open.id, revocationEpoch: epochBefore, pendingUntil: open.deadline, clockMarginMs: open.marginMs, ...(options.sealOpens === true ? { sealed: true } : {}) });
          } catch (error) {
            // By class or by name (a store built against another copy of this package throws its own class).
            if (!(error instanceof SessionRevokedError) && (error as { name?: unknown } | null)?.name !== 'SessionRevokedError') throw error;
            log('warn', 'luxel.identity.refused', { reason: 'revoked-at-open' });
            return jwks.usableNow() ? { ok: false, status: 401 } : unavailable();
          }
          if (opened.id !== open.id) {
            // S1l: the session it answered with is closed too.
            open.alsoClose(opened.id);
            log('error', 'luxel.identity.store', { reason: 'id-not-kept' });
            return { ok: false, status: 503 };
          }
          {
            const late = await fresh();
            if (late) return late;
          }
          // The binding must come back from the store (a store that drops it would close every session on
          // the next request): checked once, when the session is opened. Fail closed otherwise.
          // S1u: a provisional session is resolved for the request that opened it and for no other (`provisional`).
          const kept = await store.resolve(opened.id, { provisional: true });
          {
            const late = await fresh();
            if (late) return late;
          }
          if (kept === null) {
            // Revoked while it was being opened (an administrator's revokeUser, a backend's validate): the revocation
            // is made effective, and the request is refused.
            log('warn', 'luxel.identity.refused', { reason: 'revoked-at-open' });
            return jwks.usableNow() ? { ok: false, status: 401 } : unavailable();
          }
          if (kept.principal?.identityKey !== key || kept.principal.userId !== principal.userId) {
            log('error', 'luxel.identity.store', { reason: 'identity-key-not-kept' });
            return { ok: false, status: 503 };
          }
          // S1k: a revocation of this user that overlapped the open (even one that ended before the insert) is effective.
          if ((await revocationEpoch(principal.userId)) !== epochBefore) {
            log('warn', 'luxel.identity.refused', { reason: 'revoked-at-open' });
            return jwks.usableNow() ? { ok: false, status: 401 } : unavailable();
          }
          // The credential and the key set, last: nothing but the answer follows this check.
          if (!holds()) return await refusedLate(null);
          // The outcome is built (and logged) before the section's last statement: nothing that can throw follows it.
          const outcome = { ok: true as const, session: withIdentity(toGateway(opened), read.token as string, claims), setCookie: sessionSetCookie(opened, now()), open, undo: async () => void (await open.close('undo')) };
          log('info', 'luxel.identity.session.opened', {});
          return outcome;
        },
        gateOptions.onOpen,
      );
    },
    async recheck(req, session) {
      const read = readIdentityToken(req, config.tokenHeader);
      // During a key set outage no re-check ends a session (S1 review round 2).
      if (read.present && !(await jwks.available())) return unavailable();
      // The token first (it may wait for a key set fetch), the store last (S1 review round 2): a session
      // closed while the token was being verified is seen here.
      const verified = !read.present ? null : read.token === null ? ({ ok: false, reason: 'malformed' } as const) : await verifier.verify(read.token);
      // S1o (ADR-065 §20): a token is the request's credential once it VERIFIED: from here on it is never logged or sent.
      if (verified?.ok && read.present && read.token) known(read.token);
      const record = await carried(session.id);
      if (!record) {
        log('warn', 'luxel.identity.refused', { reason: 'session-gone' });
        return { ok: false, status: 401 };
      }
      if (!read.present) {
        // A visitor's (anonymous) session goes on without a token; a signed-in one never does. S1 review round 10:
        // the key set again after the lookup (a refresh may have failed while the store answered).
        if (!record.principal) return jwks.usableNow() ? { ok: true } : unavailable();
        if (!(await jwks.available())) return unavailable();
        log('warn', 'luxel.identity.refused', { reason: 'no-token' });
        return { ok: false, status: 401, setCookie: await closeSession(record, 'no-token') };
      }
      if (!verified) return { ok: false, status: 401 };
      if (!verified.ok) {
        log(verified.reason === 'unavailable' ? 'error' : 'warn', 'luxel.identity.refused', { reason: verified.reason });
        if (verified.reason === 'unavailable') return { ok: false, status: 503 };
        return { ok: false, status: 401, setCookie: await closeSession(record, `token-${verified.reason}`) };
      }
      if (record.principal && record.principal.identityKey !== identityKey(verified.claims.iss, verified.claims.sub)) {
        log('warn', 'luxel.identity.refused', { reason: 'another-subject' });
        return { ok: false, status: 401, setCookie: await closeSession(record, 'another-subject') };
      }
      // S1 review round 5: the token again after the store's answer (expiry, the key, the key set).
      if (!stillHolds(verified)) return refusedLate(record);
      return { ok: true };
    },
    async live(req, session, tx, liveOptions) {
      // B3: the response gate's budget for its final read runs from this call; the store gets what is left of it.
      const budgetFrom = performance.now();
      // S1 review round 4: everything again, against the key set held now and without fetching. The key set
      // must be within its lifetime for every event: a visitor's or a static form's
      // too. The request's token, if any, must verify with the key that holds now (a retired key fails) and
      // be unexpired. The store must still hold the session for the same user, bound to that token's subject.
      // The time and the key set are asked once more after the store's answer.
      // S1 review round 5: the very key again after the store's answer; and a signed-in session whose token no
      // longer holds (expired, its key retired, another subject) ends, as the gate would end it, unless the
      // key set is unusable (then nothing is touched).
      // ADR-065 §24 (M-CRED): the credential first (the outage is its first question).
      if (!jwks.usableNow()) return false;
      let credential = credentials.get(req);
      /** Why the request's token is not a credential (a caller that arrives without the gate's verification). */
      let refusal: JwtRefusal | null = null;
      if (credential === undefined) {
        // Not verified by the gate (a host that asks without it): the token against the key set held now, without a
        // fetch; from then on the same check as for any other request.
        const read = readIdentityToken(req, config.tokenHeader);
        if (!read.present) credential = null;
        else {
          const verified = read.token === null ? ({ ok: false, reason: 'malformed' } as const) : await nowVerifier.verify(read.token);
          if (verified.ok) {
            // S1o (ADR-065 §20): a token is the request's credential once it VERIFIED: from here on it is never logged or sent.
            if (read.token) known(read.token);
            credential = credentialOf(verified);
          } else refusal = verified.reason;
        }
        if (credential !== undefined) credentials.set(req, credential);
      }
      // S1p: inside an event's transaction (tx) with the row locked when the host can; otherwise the store's read.
      // S1q (finding 5): a read event's handle may be READ ONLY (nothing commits): a plain read, no lock.
      // S1u: `provisional`: asked by the response gate for the session opened for this very request.
      const record = session ? (tx !== undefined && options.resolveLocked ? await options.resolveLocked(tx, session.id, { lock: !liveOptions?.readOnly }) : await carried(session.id, { provisional: liveOptions?.provisional === true, timeoutMs: liveOptions?.timeoutMs === undefined ? undefined : leftOf(liveOptions.timeoutMs, budgetFrom) })) : null;
      if (session && (record === null || record === undefined || (record.principal?.userId ?? null) !== (session.userId ?? null))) return false;
      const end = async () => {
        // S1q (finding 4): inside an event's transaction (tx) nothing is closed through another connection (with the
        // row locked FOR SHARE by this transaction, a DELETE through the store's pool would wait for it: a
        // self-deadlock). The answer is false, the transaction rolls back, and the gateway's check before the write
        // (outside any transaction) closes the session, awaited before the response.
        if (tx !== undefined) return false;
        if (record?.principal && jwks.usableNow()) await closeSession(record, 'late');
        return false;
      };
      if (refusal !== null) return refusal === 'unavailable' ? false : end();
      if (credential === undefined) return false;
      if (record?.principal && (credential === null || record.principal.identityKey !== credential.subject)) return end();
      // M-CRED again after the store's answer, with nothing awaited after it: the time, the very key, the key set.
      const answer = judge(credential);
      if (answer === 'holds') return true;
      return answer === 'unavailable' ? false : end();
    },
  };
  // S1 review round 5: a refusal that would end a session during an outage answers the generic 503 instead.
  return {
    warm: () => methods.warm(),
    jwksHealth: methods.jwksHealth,
    // Views of the one credential check (M-CRED).
    frozen: () => judge(null) === 'unavailable',
    credential: (req) => {
      const known = credentials.get(req);
      if (known !== undefined) return judge(known);
      // Not let through by the gate: the outage, and a token that was never verified is no credential.
      if (!jwks.usableNow()) return 'unavailable';
      return readIdentityToken(req, config.tokenHeader).present ? 'invalid' : 'holds';
    },
    // The owner's boundary (set 7, item 5): a refusal whose close of the carried session was not acknowledged after
    // the retries fails closed: the generic 503 (the gate, the re-check) or false (the check before a write); when
    // the session may still be in the store, with the cookie cleared: on the 503, or by the host on the refusal it
    // writes for the request (`clearing`).
    gate: (req, gateOptions) => methods.gate(req, gateOptions).catch((error: unknown) => (error instanceof OutageAtClose ? unavailable() : error instanceof CloseFailed ? failedClosed(req, error) : Promise.reject(error))),
    recheck: (req, session) => methods.recheck(req, session).catch((error: unknown) => (error instanceof OutageAtClose ? unavailable() : error instanceof CloseFailed ? failedClosed(req, error) : Promise.reject(error))),
    live: (req, session, tx, liveOptions) =>
      methods.live(req, session, tx, liveOptions).catch((error: unknown) => {
        if (error instanceof OutageAtClose) return false;
        if (!(error instanceof CloseFailed)) return Promise.reject(error);
        // S1-A: not for the request's own provisional session (never delivered: its refusal carries no cookie, item 3).
        if (!error.ended && liveOptions?.provisional !== true) unclosed.add(req);
        return false;
      }),
    clearing: (req) => (unclosed.has(req) ? clearedSessionCookie() : undefined),
    // S1-A (set 7, item 5): a request's own end of its session (a sign-out) takes the same bounded close, and a close
    // that was not acknowledged fails the request closed like any refusal's: the caller writes the generic 503, with
    // the clearing cookie when the session may still be in the store. The errors are fixed (a store's may quote ids).
    end: (req, session) =>
      closeSession(session, 'sign-out').catch((error: unknown) => {
        if (error instanceof OutageAtClose) return Promise.reject(new Error('the key set is unusable: no session is ended'));
        if (!(error instanceof CloseFailed)) return Promise.reject(new Error('the end of the session failed'));
        log('error', 'luxel.identity.refused', { reason: 'close-failed' });
        if (!error.ended) unclosed.add(req);
        return Promise.reject(new Error('the close of a session was not acknowledged by the store: the request fails closed'));
      }),
  };
}

/** Set 7, item 5: thrown by closeSession when the store did not acknowledge the close after the retries; never leaves this module. */
class CloseFailed extends Error {
  /** `ended`: the store acknowledged the abandon that followed the failed close (the session is not live). */
  constructor(readonly ended: boolean) {
    super('the close of a session was not acknowledged by the store: the request fails closed');
  }
}

/** S1 review round 5: thrown by closeSession when the key set is unusable before its first call; never leaves this module. */
class OutageAtClose extends Error {
  constructor() {
    super('the key set is unusable: no session is ended');
  }
}
