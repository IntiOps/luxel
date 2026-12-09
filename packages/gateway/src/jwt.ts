// Sprint 13.5 (ADR-065): verification of a JSON Web Token signed by an identity provider, against the
// provider's published keys (JWKS). Written as a module of its own, with no knowledge of HTTP requests,
// sessions or luxel-host, so that the native OIDC sign-in of a later sprint reuses it as it is. It uses
// node:crypto only (no third-party dependency: claim 39).
//
// What a token must be to verify (any other token is refused, with a reason code and nothing else):
//   - three base64url parts, strictly encoded, at most 16 KiB; a JSON object in the header and payload;
//     no `crit` header (no extension is understood);
//   - `alg` in the allowed list. `none` and every HS* algorithm are never allowed: an asymmetric key is
//     never used as an HMAC secret, and a symmetric key (`kty: "oct"`) is never read from a key set;
//   - a `kid` naming a key of the key set, of the type the algorithm needs (RSA of at least 2048 bits,
//     or EC on the algorithm's curve), whose own `alg`, `use` and `key_ops`, when present, allow it;
//     the token's `jku`, `x5u`, `jwk` and `x5c` headers are never read (keys come from the configured
//     URL only);
//   - a valid signature with that key;
//   - `iss` equal to the issuer; `aud` holding one of the audiences and `azp` equal to one of the
//     authorized parties, each when configured (at least one of the two is, see identity.ts);
//   - `exp` present and in the future, `nbf` (when present) in the past and `iat` (when present) not in
//     the future, each with the configured clock skew; `sub` a non-empty, well-formed Unicode string
//     (no lone surrogate: two such subjects would hash alike once encoded); every required claim
//     present as the payload's own property.
// The signature is checked before any claim is looked at.
import { constants, createHash, createPublicKey, type KeyObject, verify as verifySignature } from 'node:crypto';
import { DEFAULT_IDENTITY_JWT_ALGORITHMS, IDENTITY_JWT_ALGORITHMS, type IdentityJwtAlgorithm, isIdentityJwtAlgorithm } from '@luxel-framework/check';

export type JwtAlgorithm = 'RS256' | 'RS384' | 'RS512' | 'PS256' | 'PS384' | 'PS512' | 'ES256' | 'ES384' | 'ES512';

interface AlgorithmSpec {
  kty: 'RSA' | 'EC';
  hash: 'sha256' | 'sha384' | 'sha512';
  pss?: true;
  crv?: 'P-256' | 'P-384' | 'P-521';
}

// S1t (ADR-065 §24, class C): ONE allowlist for `luxel build` and luxel-host (@luxel-framework/check). This table is
// keyed by it, so it holds exactly the algorithms the build accepts in `identity.algorithms`, and no other.
const ALGORITHMS: Readonly<Record<IdentityJwtAlgorithm, AlgorithmSpec>> = Object.freeze({
  RS256: { kty: 'RSA', hash: 'sha256' },
  RS384: { kty: 'RSA', hash: 'sha384' },
  RS512: { kty: 'RSA', hash: 'sha512' },
  PS256: { kty: 'RSA', hash: 'sha256', pss: true },
  PS384: { kty: 'RSA', hash: 'sha384', pss: true },
  PS512: { kty: 'RSA', hash: 'sha512', pss: true },
  ES256: { kty: 'EC', hash: 'sha256', crv: 'P-256' },
  ES384: { kty: 'EC', hash: 'sha384', crv: 'P-384' },
  ES512: { kty: 'EC', hash: 'sha512', crv: 'P-521' },
});

/** Every algorithm this module can verify. Asymmetric only: no `none`, no HS*. */
export const JWT_ALGORITHMS: readonly JwtAlgorithm[] = IDENTITY_JWT_ALGORITHMS;
export const DEFAULT_JWT_ALGORITHMS: readonly JwtAlgorithm[] = DEFAULT_IDENTITY_JWT_ALGORITHMS;
export const isJwtAlgorithm = (value: unknown): value is JwtAlgorithm => isIdentityJwtAlgorithm(value);

/** The longest token read (a Keycloak access token with many roles is a few KiB). */
export const MAX_TOKEN_LENGTH = 16 * 1024;
const MIN_RSA_BITS = 2048;

/** The claims of a verified token. Only `iss`, `sub` and `exp` are certain to be there. */
export interface JwtClaims {
  readonly iss: string;
  readonly sub: string;
  readonly exp: number;
  readonly aud?: string | readonly string[];
  readonly azp?: string;
  readonly iat?: number;
  readonly nbf?: number;
  readonly [claim: string]: unknown;
}

export type JwtRefusal =
  | 'malformed'
  | 'algorithm'
  | 'kid'
  | 'signature'
  | 'issuer'
  | 'audience'
  | 'authorized-party'
  | 'expired'
  | 'not-yet-valid'
  | 'claims'
  /** The key set could not be fetched (or is too old and could not be refreshed): fail closed. */
  | 'unavailable';

/** On success, also the key that verified the signature (S1 review round 5: a later check asks that it still holds). */
export type JwtVerifyResult = { ok: true; claims: JwtClaims; expiresAt: number; kid: string; alg: JwtAlgorithm; key: KeyObject } | { ok: false; reason: JwtRefusal };

/* ------------------------------------------------------------------ */
/* Parsing                                                             */
/* ------------------------------------------------------------------ */

const SHAPE = /^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]*$/;

function strictBase64url(part: string): Buffer | null {
  const bytes = Buffer.from(part, 'base64url');
  // Node decodes leniently; a part that does not round-trip is not canonical base64url.
  return bytes.toString('base64url') === part ? bytes : null;
}

function jsonObject(bytes: Buffer): Record<string, unknown> | null {
  try {
    // Malformed UTF-8 is refused, never replaced by U+FFFD (S1 review round 2: two different byte strings
    // must not decode to one subject).
    const value: unknown = JSON.parse(new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes), (key, v) => {
      if (key === '__proto__' || key === 'constructor' || key === 'prototype') throw new SyntaxError('forbidden key');
      return v;
    });
    return value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

export interface ParsedJwt {
  header: Record<string, unknown>;
  payload: Record<string, unknown>;
  signingInput: Buffer;
  signature: Buffer;
}

/** The token's parts, or null when it is not a well-formed JWS compact serialization. */
export function parseJwt(token: unknown): ParsedJwt | null {
  if (typeof token !== 'string' || token.length > MAX_TOKEN_LENGTH || !SHAPE.test(token)) return null;
  const [h, p, s] = token.split('.') as [string, string, string];
  const headerBytes = strictBase64url(h);
  const payloadBytes = strictBase64url(p);
  const signature = strictBase64url(s);
  if (!headerBytes || !payloadBytes || !signature) return null;
  const header = jsonObject(headerBytes);
  const payload = jsonObject(payloadBytes);
  if (!header || !payload) return null;
  return { header, payload, signingInput: Buffer.from(`${h}.${p}`, 'ascii'), signature };
}

/* ------------------------------------------------------------------ */
/* Key set (JWKS)                                                      */
/* ------------------------------------------------------------------ */

interface KeyEntry {
  key: KeyObject;
  kty: 'RSA' | 'EC';
  crv?: string;
  alg?: JwtAlgorithm;
}

export type KeyLookup = { ok: true; key: KeyObject; until: number } | { ok: false; reason: 'kid' | 'algorithm' | 'unavailable' };

/** Where a verifier gets its keys. The JWKS cache below is one; a test may give another. */
export interface KeySource {
  key(kid: string, alg: JwtAlgorithm): Promise<KeyLookup>;
  /**
   * False while the source has no usable set. A verifier asks it before any key lookup so even a
   * malformed token or disallowed algorithm answers `unavailable` during an outage. A source without
   * this method is always available.
   */
  available?(): Promise<boolean>;
}

export interface JwksCacheOptions {
  /** The provider's key set (http or https; identity.ts refuses http in production). */
  url: string;
  fetch?: typeof fetch;
  /** One fetch's limit. Default 5 000 ms. */
  timeoutMs?: number;
  /** How long a fetched key set is used. Default 600 000 ms; after it, a refresh that fails denies everything. */
  maxAgeMs?: number;
  /** Minimum interval for unknown-kid refreshes of a healthy set. Default 30 000 ms. */
  minRefreshMs?: number;
  /** The largest key set read. Default 64 KiB. */
  maxBytes?: number;
  /** The most keys in one set; a larger set is refused whole (S1 review round 2). Default 32. */
  maxKeys?: number;
  now?: () => number;
  /** Told when a fetch fails (the reason is a fixed word; never a URL, a key or a body). */
  onError?: (reason: 'network' | 'status' | 'too-large' | 'invalid') => void;
}

export type JwksState = 'ok' | 'stale' | 'failing';

export interface JwksCache extends KeySource {
  /** Fetches the key set now (start-up warm-up); never throws. */
  refresh(): Promise<boolean>;
  /** Whether a usable set is held. Retries a failed fetch when due, in the background while keys are usable. */
  available(): Promise<boolean>;
  /** Whether a set within its original cache lifetime is held. Used inside an event's transaction. */
  usableNow(): boolean;
  /** State of the held set, without fetching. */
  state(): JwksState;
  /** The key from the held set, without fetching. Used inside an event's transaction. */
  keyNow(kid: string, alg: JwtAlgorithm): Promise<KeyLookup>;
  /**
   * ADR-065 §24 (M-CRED): the same answer as `keyNow`, synchronously: the key the set held now keeps under a kid.
   * It awaits nothing, so the credential check that asks it can run immediately before a write.
   */
  heldKey(kid: string, alg: JwtAlgorithm): KeyLookup;
}

class JwksError extends Error {
  constructor(readonly reason: 'network' | 'status' | 'too-large' | 'invalid') {
    super(`jwks: ${reason}`);
  }
}

/** One key of a set as a public KeyObject, or null when it cannot sign a token this module verifies. */
function keyEntry(jwk: unknown): [string, KeyEntry] | null {
  if (!jwk || typeof jwk !== 'object' || Array.isArray(jwk)) return null;
  const k = jwk as Record<string, unknown>;
  if (typeof k['kid'] !== 'string' || k['kid'] === '' || k['kid'].length > 256) return null;
  if (k['use'] !== undefined && k['use'] !== 'sig') return null;
  if (k['key_ops'] !== undefined && !(Array.isArray(k['key_ops']) && k['key_ops'].includes('verify'))) return null;
  if (k['alg'] !== undefined && !isJwtAlgorithm(k['alg'])) return null;
  // Only the public members are given to createPublicKey; "oct" (a shared secret) is never a key here.
  let pub: Record<string, unknown>;
  if (k['kty'] === 'RSA' && typeof k['n'] === 'string' && typeof k['e'] === 'string') pub = { kty: 'RSA', n: k['n'], e: k['e'] };
  else if (k['kty'] === 'EC' && typeof k['crv'] === 'string' && typeof k['x'] === 'string' && typeof k['y'] === 'string') pub = { kty: 'EC', crv: k['crv'], x: k['x'], y: k['y'] };
  else return null;
  let key: KeyObject;
  try {
    key = createPublicKey({ key: pub as never, format: 'jwk' });
  } catch {
    return null;
  }
  if (pub['kty'] === 'RSA' && (key.asymmetricKeyDetails?.modulusLength ?? 0) < MIN_RSA_BITS) return null;
  return [k['kid'], { key, kty: pub['kty'] as 'RSA' | 'EC', ...(pub['crv'] ? { crv: pub['crv'] as string } : {}), ...(k['alg'] ? { alg: k['alg'] as JwtAlgorithm } : {}) }];
}

/**
 * The provider's key set, kept for `maxAgeMs`. Unknown kids can trigger a refresh of a healthy set
 * once per `minRefreshMs`, preserving its expiry. After a failure, keys already held can still
 * verify tokens until that expiry. A missing key is unavailable until a fetch succeeds again.
 */
export function createJwksCache(options: JwksCacheOptions): JwksCache {
  const doFetch = options.fetch ?? fetch;
  const now = options.now ?? Date.now;
  const maxAge = options.maxAgeMs ?? 600_000;
  const minRefresh = options.minRefreshMs ?? 30_000;
  const maxBytes = options.maxBytes ?? 64 * 1024;
  const maxKeys = options.maxKeys ?? 32;
  const retryCap = Math.min(30_000, minRefresh);
  let held: { keys: Map<string, KeyEntry>; expiresAt: number } | null = null;
  let lastAttempt = Number.NEGATIVE_INFINITY;
  let inflight: Promise<boolean> | null = null;
  let retry: { at: number; delay: number } | null = null;
  const usableSet = () => held !== null && now() < held.expiresAt ? held : null;

  const load = async (): Promise<Map<string, KeyEntry>> => {
    let response: Response;
    try {
      response = await doFetch(options.url, { headers: { Accept: 'application/json' }, redirect: 'error', signal: AbortSignal.timeout(options.timeoutMs ?? 5_000) });
    } catch {
      throw new JwksError('network');
    }
    if (response.status !== 200) {
      await response.body?.cancel().catch(() => {});
      throw new JwksError('status');
    }
    if (Number(response.headers.get('content-length') ?? 0) > maxBytes) {
      await response.body?.cancel().catch(() => {});
      throw new JwksError('too-large');
    }
    // Read within the bound as it arrives (a body without Content-Length, or one that decompresses past
    // the bound, is cancelled at the bound, never buffered whole).
    const chunks: Uint8Array[] = [];
    let size = 0;
    const reader = response.body?.getReader();
    try {
      for (;;) {
        const part = reader ? await reader.read() : { done: true as const, value: undefined };
        if (part.done) break;
        size += part.value.byteLength;
        if (size > maxBytes) {
          await reader?.cancel().catch(() => {});
          throw new JwksError('too-large');
        }
        chunks.push(part.value);
      }
    } catch (error) {
      if (error instanceof JwksError) throw error;
      throw new JwksError('network');
    }
    const bytes = Buffer.concat(chunks);
    const body = jsonObject(bytes);
    const list = body?.['keys'];
    if (!Array.isArray(list)) throw new JwksError('invalid');
    // A set larger than the bound is refused whole, never read in part (S1 review round 2).
    if (list.length > maxKeys) throw new JwksError('too-large');
    // A kid named twice anywhere in the set, by usable entries or not, is trusted for no key (which one
    // signed is ambiguous).
    const named = new Map<string, number>();
    for (const jwk of list) {
      const kid = jwk && typeof jwk === 'object' && !Array.isArray(jwk) ? (jwk as Record<string, unknown>)['kid'] : undefined;
      if (typeof kid === 'string') named.set(kid, (named.get(kid) ?? 0) + 1);
    }
    const keys = new Map<string, KeyEntry>();
    for (const jwk of list) {
      const entry = keyEntry(jwk);
      if (entry && named.get(entry[0]) === 1) keys.set(...entry);
    }
    return keys;
  };

  /** One fetch at a time; callers that need fresh keys share it. */
  const refresh = (keepExpiry = false): Promise<boolean> => {
    if (inflight) return inflight;
    lastAttempt = now();
    inflight = load()
      .then(
        (keys) => {
          const expiresAt = (keepExpiry ? usableSet()?.expiresAt : undefined) ?? now() + maxAge;
          held = { keys, expiresAt };
          retry = null;
          return true;
        },
        (error: unknown) => {
          const delay = Math.min(retryCap, retry ? retry.delay * 2 : 1_000);
          retry = { at: now() + delay, delay };
          try {
            options.onError?.(error instanceof JwksError ? error.reason : 'network');
          } catch {
            // A logging failure must not leave a background retry rejected.
          }
          return false;
        },
      )
      .finally(() => {
        inflight = null;
      });
    return inflight;
  };

  const available = async (): Promise<boolean> => {
    if (usableSet()) {
      if (retry && now() >= retry.at) void refresh().catch(() => {});
      return true;
    }
    return inflight ?? (retry && now() < retry.at ? false : refresh());
  };

  const heldKey = (kid: string, alg: JwtAlgorithm): KeyLookup => {
    const set = usableSet();
    if (!set) return { ok: false, reason: 'unavailable' };
    const entry = set.keys.get(kid);
    if (!entry) return { ok: false, reason: retry ? 'unavailable' : 'kid' };
    const spec = ALGORITHMS[alg];
    if (entry.kty !== spec.kty || (spec.crv && entry.crv !== spec.crv) || (entry.alg !== undefined && entry.alg !== alg)) return { ok: false, reason: 'algorithm' };
    return { ok: true, key: entry.key, until: set.expiresAt };
  };

  return {
    async key(kid, alg) {
      if (!(await available())) return { ok: false, reason: 'unavailable' };
      if (!usableSet()?.keys.has(kid)) {
        if (inflight) await inflight;
        else if (!retry && now() - lastAttempt >= minRefresh) await refresh(true);
      }
      return heldKey(kid, alg);
    },
    usableNow: () => usableSet() !== null,
    state() {
      if (!usableSet()) return 'failing';
      return retry ? 'stale' : 'ok';
    },
    heldKey,
    async keyNow(kid, alg) {
      return heldKey(kid, alg);
    },
    refresh: () => refresh(),
    available,
  };
}

/* ------------------------------------------------------------------ */
/* Verifier                                                            */
/* ------------------------------------------------------------------ */

export interface JwtVerifierOptions {
  issuer: string;
  /** The token's `aud` must hold one of these (when given). */
  audience?: readonly string[];
  /** The token's `azp` must be one of these (when given). */
  authorizedParty?: readonly string[];
  algorithms: readonly JwtAlgorithm[];
  clockSkewSeconds: number;
  /** Claims that must be present (not undefined, not null). */
  requiredClaims?: readonly string[];
  keys: KeySource;
  now?: () => number;
  /** Verified tokens kept (by hash) until they expire. Default 10 000. */
  cacheMax?: number;
}

export interface JwtVerifier {
  verify(token: string): Promise<JwtVerifyResult>;
}

/** The key of a token in the verification cache (the token itself is never kept). */
export const tokenHash = (token: string): string => createHash('sha256').update(`luxel-jwt:${token}`).digest('base64url');

const isTime = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value);
/** A UTF-16 code unit of a surrogate pair without its other half (not well-formed Unicode). */
const LONE_SURROGATE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;

export function createJwtVerifier(options: JwtVerifierOptions): JwtVerifier {
  if (!options.audience?.length && !options.authorizedParty?.length) throw new Error('jwt verifier: an audience or an authorized party is required');
  if (options.algorithms.length === 0 || !options.algorithms.every(isJwtAlgorithm)) throw new Error('jwt verifier: the algorithms must be asymmetric ones this module knows (never none, never HS*)');
  if (!Number.isInteger(options.clockSkewSeconds) || options.clockSkewSeconds < 0) throw new Error('jwt verifier: the clock skew is a non-negative integer');
  const now = options.now ?? Date.now;
  const allowed = new Set<string>(options.algorithms);
  const skewMs = options.clockSkewSeconds * 1000;
  const cacheMax = options.cacheMax ?? 10_000;
  /**
   * Verified tokens by hash: the claims, until when they hold and the key that checked them (insertion
   * order: oldest first). A hit still asks the key source for that key, so the cached answer cannot
   * outlive the key set that verified it.
   */
  type Verified = { claims: JwtClaims; until: number; expiresAt: number; kid: string; alg: JwtAlgorithm; key: KeyObject };
  const verified = new Map<string, Verified>();

  // Constant time at capacity (S1 review round 2): the oldest entry goes; an expired one is dropped when read.
  const remember = (hash: string, entry: Verified) => {
    if (verified.size >= cacheMax && !verified.has(hash)) verified.delete(verified.keys().next().value as string);
    verified.set(hash, entry);
  };

  return {
    async verify(token) {
      // S1 review round 2: during an outage nothing is judged, not even a malformed token (fail closed:
      // `unavailable` leaves every session as it is; a refusal would end one).
      if (options.keys.available && !(await options.keys.available())) return { ok: false, reason: 'unavailable' };
      const hash = tokenHash(typeof token === 'string' ? token : '');
      const cached = verified.get(hash);
      if (cached) {
        if (now() < cached.until) {
          const still = await options.keys.key(cached.kid, cached.alg);
          // The very key that checked the signature (S1 review round 2): a key set that now holds another key
          // under the same `kid` verifies the token again, and so refuses one signed by the retired key.
          // S1 review round 6: the time again after the lookup (it may have waited for a fetch); past it, the
          // token is verified again below, which refuses an expired one.
          if (still.ok && still.key.equals(cached.key) && now() < cached.until) return { ok: true, claims: cached.claims, expiresAt: cached.expiresAt, kid: cached.kid, alg: cached.alg, key: cached.key };
          verified.delete(hash);
          if (!still.ok) return { ok: false, reason: still.reason };
        } else verified.delete(hash);
      }
      const parsed = parseJwt(token);
      if (!parsed) return { ok: false, reason: 'malformed' };
      const { header, payload } = parsed;
      if (header['crit'] !== undefined) return { ok: false, reason: 'malformed' };
      const alg = header['alg'];
      if (!isJwtAlgorithm(alg) || !allowed.has(alg)) return { ok: false, reason: 'algorithm' };
      const kid = header['kid'];
      if (typeof kid !== 'string' || kid === '' || kid.length > 256) return { ok: false, reason: 'kid' };
      const found = await options.keys.key(kid, alg);
      if (!found.ok) return { ok: false, reason: found.reason };
      const spec = ALGORITHMS[alg];
      let valid = false;
      try {
        valid = verifySignature(
          spec.hash,
          parsed.signingInput,
          spec.kty === 'EC' ? { key: found.key, dsaEncoding: 'ieee-p1363' } : spec.pss ? { key: found.key, padding: constants.RSA_PKCS1_PSS_PADDING, saltLength: constants.RSA_PSS_SALTLEN_DIGEST } : { key: found.key, padding: constants.RSA_PKCS1_PADDING },
          parsed.signature,
        );
      } catch {
        valid = false;
      }
      if (!valid) return { ok: false, reason: 'signature' };
      // Claims, only now that the signature holds.
      if (payload['iss'] !== options.issuer) return { ok: false, reason: 'issuer' };
      if (options.audience?.length) {
        const aud = payload['aud'];
        const list = typeof aud === 'string' ? [aud] : Array.isArray(aud) && aud.every((a) => typeof a === 'string') ? (aud as string[]) : [];
        if (!list.some((a) => options.audience?.includes(a))) return { ok: false, reason: 'audience' };
      }
      if (options.authorizedParty?.length) {
        const azp = payload['azp'];
        if (typeof azp !== 'string' || !options.authorizedParty.includes(azp)) return { ok: false, reason: 'authorized-party' };
      }
      const at = now();
      const exp = payload['exp'];
      if (!isTime(exp)) return { ok: false, reason: 'claims' };
      if (at >= exp * 1000 + skewMs) return { ok: false, reason: 'expired' };
      const nbf = payload['nbf'];
      if (nbf !== undefined && (!isTime(nbf) || at < nbf * 1000 - skewMs)) return { ok: false, reason: 'not-yet-valid' };
      const iat = payload['iat'];
      if (iat !== undefined && (!isTime(iat) || iat * 1000 - skewMs > at)) return { ok: false, reason: 'not-yet-valid' };
      const sub = payload['sub'];
      if (typeof sub !== 'string' || sub === '' || sub.length > 1024 || LONE_SURROGATE.test(sub)) return { ok: false, reason: 'claims' };
      // Own properties only: an inherited member (`toString`) is not a claim of the token.
      for (const name of options.requiredClaims ?? []) if (!Object.hasOwn(payload, name) || payload[name] === undefined || payload[name] === null) return { ok: false, reason: 'claims' };
      // S1o (ADR-065 §20): a deep, frozen copy: the claims are shared by every request with this token (the cache) and
      // handed to the app's mapping; nothing nested in them (realm_access.roles, groups) can be changed for the next one.
      const claims = deepFrozen(structuredClone(payload)) as JwtClaims;
      const expiresAt = exp * 1000;
      // Kept until the token expires, and never past the key set it was checked with.
      remember(hash, { claims, until: Math.min(expiresAt + skewMs, found.until), expiresAt, kid, alg, key: found.key });
      return { ok: true, claims, expiresAt, kid, alg, key: found.key };
    },
  };
}

/** S1o: a JSON value frozen at every level (the verified claims). */
function deepFrozen<T>(value: T): T {
  if (value !== null && typeof value === 'object' && !Object.isFrozen(value)) {
    for (const key of Object.keys(value)) deepFrozen((value as Record<string, unknown>)[key]);
    Object.freeze(value);
  }
  return value;
}
