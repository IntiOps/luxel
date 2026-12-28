// Small pieces the gateway needs: security headers, Origin check, bounded
// body reading, a token-bucket rate limiter and the request scope (what a response must never hold).
import { AsyncLocalStorage } from 'node:async_hooks';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { BlockList, isIP } from 'node:net';
import { brotliCompressSync, gzipSync, constants as zlib } from 'node:zlib';
import { encodeErrorResponse } from '@luxel-framework/protocol';
import { jsonLogger, newRequestId, routeLabel } from './log.js';

export { jsonLogger, type Logger } from './log.js';
import { hashSessionId, readSessionCookie } from './session-store.js';
import { timing } from './timing.js';

/* ------------------------------------------------------------------ */
/* Headers                                                             */
/* ------------------------------------------------------------------ */

const HASH = /^sha256-[A-Za-z0-9+/]{43}=$/;

/**
 * API response header policy (ADR-006): the same minimal set as the lab's baselines
 * (examples/shared/server/api-headers.mjs). Documents keep securityHeaders(); JSON answers are
 * never rendered, so they carry only nosniff, no-store and same-origin CORP (they hold user data).
 */
export const API_HEADERS: Readonly<Record<string, string>> = Object.freeze({
  'X-Content-Type-Options': 'nosniff',
  'Cache-Control': 'no-store',
  'Cross-Origin-Resource-Policy': 'same-origin',
});

/**
 * Full set, for documents (pages) and static files. CLAUDE.md decision 13, as amended by decision
 * 15: script-src lists only the hashes of the runtime modules (and the import map) the page may
 * run; style-src adds the hash of the page's inline per-view CSS when there is one. Trusted Types
 * are required and no policy may be created. Everything else is closed.
 */
export function securityHeaders(policy: string | { scripts: readonly string[]; styles?: readonly string[] }): Record<string, string> {
  const { scripts, styles = [] } = typeof policy === 'string' ? { scripts: [policy] } : policy;
  for (const hash of [...scripts, ...styles]) if (!HASH.test(hash)) throw new Error('script and style hashes must look like sha256-<base64 of 32 bytes>');
  const csp = [
    "default-src 'none'",
    scripts.length ? `script-src ${scripts.map((h) => `'${h}'`).join(' ')}` : "script-src 'none'",
    `style-src 'self'${styles.map((h) => ` '${h}'`).join('')}`,
    "img-src 'self'",
    "font-src 'self'",
    "connect-src 'self'",
    "base-uri 'none'",
    "form-action 'self'",
    "frame-ancestors 'none'",
    "require-trusted-types-for 'script'",
    "trusted-types 'none'",
  ].join('; ');
  return {
    'Content-Security-Policy': csp,
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'no-referrer',
    'Permissions-Policy': 'camera=(), microphone=(), geolocation=(), payment=(), usb=(), serial=(), hid=(), bluetooth=(), clipboard-read=(), display-capture=()',
    'X-Frame-Options': 'DENY',
    'Cross-Origin-Opener-Policy': 'same-origin',
    'Cross-Origin-Resource-Policy': 'same-origin',
  };
}

/* ------------------------------------------------------------------ */
/* Origin                                                              */
/* ------------------------------------------------------------------ */

const LOOPBACK = new Set(['localhost', '127.0.0.1', '[::1]']);

/**
 * Origin must name this host: https always, http only on loopback (local runs). Sprint 11 (red team
 * RT-11): it must be exactly a serialized origin (no path, no trailing slash) and its scheme must be
 * the request's: https on a TLS connection; else the scheme the proxy forwards (the last
 * `X-Forwarded-Proto` entry); else http on a loopback name (a direct local run) and https elsewhere
 * (TLS terminated in front, as production requires).
 */
export function isSameOrigin(req: IncomingMessage): boolean {
  const origin = req.headers.origin;
  const host = req.headers.host;
  if (!origin || !host) return false;
  let url: URL;
  try {
    url = new URL(origin);
  } catch {
    return false;
  }
  if (url.origin !== origin || url.host !== host) return false;
  const forwarded = String(req.headers['x-forwarded-proto'] ?? '').split(',').pop()?.trim().toLowerCase();
  const scheme = (req.socket as { encrypted?: boolean } | undefined)?.encrypted ? 'https:' : forwarded === 'https' || forwarded === 'http' ? `${forwarded}:` : LOOPBACK.has(url.hostname) ? 'http:' : 'https:';
  return url.protocol === scheme && (scheme === 'https:' || LOOPBACK.has(url.hostname));
}

/* ------------------------------------------------------------------ */
/* Body                                                                */
/* ------------------------------------------------------------------ */

export type BodyResult = { ok: true; text: string } | { ok: false; reason: 'too-large' };

/** Reads at most `limit` bytes; never buffers more than that. */
export function readBody(req: IncomingMessage, limit: number): Promise<BodyResult> {
  return new Promise((resolve, reject) => {
    if (Number(req.headers['content-length'] ?? 0) > limit) {
      req.resume();
      resolve({ ok: false, reason: 'too-large' });
      return;
    }
    let size = 0;
    let done = false;
    const chunks: Buffer[] = [];
    req.on('data', (chunk: Buffer) => {
      if (done) return;
      size += chunk.length;
      if (size > limit) {
        done = true;
        resolve({ ok: false, reason: 'too-large' });
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (!done) resolve({ ok: true, text: Buffer.concat(chunks).toString('utf8') });
    });
    req.on('error', reject);
  });
}

/* ------------------------------------------------------------------ */
/* Rate limiting                                                       */
/* ------------------------------------------------------------------ */

export interface RateLimitOptions {
  /** Burst size. */
  capacity: number;
  /** Tokens added per second. */
  refillPerSecond: number;
  /**
   * Sprint 13.5 (S1 review): the most buckets kept in memory. A new key past it drops the bucket used
   * least recently (constant time: the map is kept in order of use; S1 review round 2). Default: no bound.
   */
  maxKeys?: number;
}

export type RateLimitResult = { ok: true } | { ok: false; retryAfterMs: number };

/**
 * Sprint 9 (ADR-040): the rate-limit contract. `shared` is true when every node takes from the same
 * buckets (the limit is global, not per node); @luxel-framework/postgres has one. Keys never carry a secret
 * (the gateway passes a hash of the session).
 */
export interface RateLimiter {
  readonly kind: string;
  readonly shared: boolean;
  take(key: string, now?: number): RateLimitResult | Promise<RateLimitResult>;
}

export interface MemoryRateLimiter extends RateLimiter {
  take(key: string, now?: number): RateLimitResult;
  /** The buckets held now. */
  size(): number;
}

/**
 * Sprint 13.5 (A8, review): the most buckets each of the gateway's default (memory) limiters keeps. A
 * request without a session has a bucket per address group: past this, the least recently used goes.
 */
export const DEFAULT_LIMITER_KEYS = 100_000;

/** In-memory token buckets, one per key (session or client address). One process. */
export function createRateLimiter({ capacity, refillPerSecond, maxKeys }: RateLimitOptions): MemoryRateLimiter {
  if (maxKeys !== undefined && (!Number.isInteger(maxKeys) || maxKeys < 1)) throw new Error('rate limiter: maxKeys is a positive integer');
  const buckets = new Map<string, { tokens: number; updatedAt: number }>();
  const sweep = setInterval(() => {
    const cutoff = Date.now() - (capacity / refillPerSecond) * 1000 * 2;
    for (const [key, bucket] of buckets) if (bucket.updatedAt < cutoff) buckets.delete(key);
  }, 60_000);
  sweep.unref();

  return {
    kind: 'memory',
    shared: false,
    /** Takes one token; when empty, says how long until the next one. */
    size: () => buckets.size,
    take(key: string, now = Date.now()): RateLimitResult {
      if (maxKeys !== undefined && buckets.size >= maxKeys && !buckets.has(key)) buckets.delete(buckets.keys().next().value as string);
      const bucket = buckets.get(key) ?? { tokens: capacity, updatedAt: now };
      bucket.tokens = Math.min(capacity, bucket.tokens + ((now - bucket.updatedAt) / 1000) * refillPerSecond);
      bucket.updatedAt = now;
      // Most recently used last, so the first key is always the least recently used.
      buckets.delete(key);
      buckets.set(key, bucket);
      if (bucket.tokens >= 1) {
        bucket.tokens -= 1;
        return { ok: true };
      }
      return { ok: false, retryAfterMs: Math.ceil(((1 - bucket.tokens) / refillPerSecond) * 1000) };
    },
  };
}

/* ------------------------------------------------------------------ */
/* Replay guard (Sprint 10, ADR-046)                                   */
/* ------------------------------------------------------------------ */

/**
 * Spends a single-use value once. The static views' form tokens are stored nowhere when they are
 * issued; when one is USED its nonce is claimed here until the token would expire, so the same
 * token is refused a second time. `shared` is true when every node claims in the same place (several
 * nodes need it; @luxel-framework/postgres has one). Keys are hashes, never the token.
 */
export interface ReplayGuard {
  readonly kind: string;
  readonly shared: boolean;
  /** True the first time `key` is claimed before `expiresAt` (ms since the epoch); false after. */
  claim(key: string, expiresAt: number, now?: number): boolean | Promise<boolean>;
}

/** One process: a map of spent keys, swept as they expire, bounded (oldest out). */
export function createMemoryReplayGuard(options: { max?: number } = {}): ReplayGuard {
  const max = options.max ?? 100_000;
  const spent = new Map<string, number>();
  return {
    kind: 'memory',
    shared: false,
    claim(key, expiresAt, now = Date.now()) {
      const at = spent.get(key);
      if (at !== undefined && at > now) return false;
      if (spent.size >= max) {
        for (const [k, at] of spent) if (at <= now) spent.delete(k);
        // Sprint 11 (SEC-STATIC-REVIEW, ADR-049): still full of unexpired claims → refuse. Evicting the
        // oldest claim (Sprint 10) let a token whose nonce was evicted be used again before it expired.
        // Failing closed costs availability (a login waits until claims expire), never a replay.
        if (spent.size >= max) return false;
      }
      spent.set(key, expiresAt);
      return true;
    },
  };
}

/** The family of a bare IP address, or 0. */
function ipFamily(address: string): 0 | 4 | 6 {
  return /^[0-9A-Fa-f:.]{2,45}$/.test(address) ? (isIP(address) as 0 | 4 | 6) : 0;
}

const IPV4_MAPPED_PREFIX = 0xffffn;
const IPV4_MASK = 0xffff_ffffn;

function ipv4Address(n: bigint): string {
  return [24n, 16n, 8n, 0n].map((shift) => ((n >> shift) & 0xffn).toString()).join('.');
}

function withoutZone(address: string): string {
  const zone = address.indexOf('%');
  return zone !== -1 && isIP(address) === 6 ? address.slice(0, zone) : address;
}

/**
 * An IPv4-mapped IPv6 address (a dual-stack socket's peer, or a proxy's X-Forwarded-For entry) is its IPv4 address.
 * Sprint 13.5 (E1 review r1, finding 3): every spelling of the mapped range (dotted `::ffff:1.2.3.4`, hexadecimal
 * `::ffff:0102:0304`, expanded, any case) gives the same dotted IPv4 address, so the trusted-hop match and the
 * rate-limit buckets see one client as one address. Anything else is returned unchanged.
 */
export function unmapped(address: string): string {
  if (ipFamily(address) !== 6) return address;
  const n = addressNumber(address, 6);
  return n >> 32n === IPV4_MAPPED_PREFIX ? ipv4Address(n) : address;
}

function canonicalAddress(address: string): string {
  return unmapped(withoutZone(address));
}

function ipv4Number(address: string): bigint {
  return address.split('.').reduce((n, part) => (n << 8n) | BigInt(part), 0n);
}

/** Expand a dotted IPv4 suffix before counting the hextets omitted by `::`. */
function ipv6Hextets(address: string): string[] {
  let text = address;
  const suffixStart = address.lastIndexOf(':') + 1;
  const suffix = address.slice(suffixStart);
  if (suffix.includes('.') && isIP(suffix) === 4) {
    const v4 = ipv4Number(suffix);
    text = `${address.slice(0, suffixStart)}${(v4 >> 16n).toString(16)}:${(v4 & 0xffffn).toString(16)}`;
  }
  const [head = '', rest] = text.split('::');
  const left = head === '' ? [] : head.split(':');
  const right = rest === undefined || rest === '' ? [] : rest.split(':');
  return rest === undefined ? left : [...left, ...Array<string>(Math.max(0, 8 - left.length - right.length)).fill('0'), ...right];
}

/** An address (already valid for its family, no zone) as a number. */
function addressNumber(address: string, family: 4 | 6): bigint {
  if (family === 4) return ipv4Number(address);
  return ipv6Hextets(address).reduce((n, group) => (n << 16n) | BigInt(`0x${group}`), 0n);
}

/** The most addresses the union of one family's entries may cover: four of the widest entries (a /6, a /14). */
const UNION_LIMIT = { 4: 1n << 26n, 6: 1n << 114n } as const;

/**
 * Sprint 12.6 (E1): the hops `LUXEL_TRUST_PROXY` lists, addresses or CIDRs separated by commas. Unset, empty
 * or `0` trusts nothing. Mapped addresses and subnets count as IPv4. Zone identifiers are refused. There is no
 * "trust all": `1`, a CIDR wider than /8 (IPv4) or /16 (IPv6), an IPv6 subnet covering the mapped range, and a
 * list whose entries of one family together cover more addresses than four of the widest entries would (a /6
 * for IPv4, a /14 for IPv6; overlaps counted once), so that no list adds up to everything, are errors, as is
 * anything that is not an address or a CIDR.
 * Throws, without the value in the message.
 */
export function parseTrustedProxies(value: string | undefined): BlockList | null {
  const text = value?.trim() ?? '';
  if (text === '' || text === '0') return null;
  const list = new BlockList();
  const ranges: Record<4 | 6, Array<[bigint, bigint]>> = { 4: [], 6: [] };
  const refuse: () => never = () => {
    throw new Error('LUXEL_TRUST_PROXY must list the trusted proxies (addresses, or CIDRs no wider than /8 for IPv4 or /16 for IPv6 and together no more than a /6 or a /14, separated by commas) or be 0; no value trusts every peer');
  };
  for (const entry of text.split(',')) {
    const [input = '', prefix, extra] = entry.trim().split('/');
    const address = unmapped(input);
    const family = ipFamily(address);
    if (family === 0 || extra !== undefined) refuse();
    const width = family === 4 ? 32 : 128;
    const mapped = family === 4 && input.includes(':');
    let bits: number | undefined;
    if (prefix !== undefined) {
      if (!/^[0-9]{1,3}$/.test(prefix)) refuse();
      bits = Number(prefix) - (mapped ? 96 : 0);
      if (bits < (family === 4 ? 8 : 16) || bits > width) refuse();
    }
    const host = BigInt(width - (bits ?? width));
    const network = addressNumber(address, family) >> host;
    // Node's BlockList also matches IPv4 against a native IPv6 subnet covering the mapped prefix.
    if (family === 6 && network === ((IPV4_MAPPED_PREFIX << 32n) >> host)) refuse();
    ranges[family].push([network << host, 1n << host]);
    if (bits === undefined) list.addAddress(address, `ipv${family}`);
    else list.addSubnet(address, bits, `ipv${family}`);
  }
  for (const family of [4, 6] as const) {
    // The union of the family's ranges, overlaps counted once (CIDR blocks either nest or do not meet).
    let covered = 0n;
    let end = -1n;
    for (const [start, size] of ranges[family].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) {
      if (start + size <= end) continue;
      covered += start + size - (start > end ? start : end);
      end = start + size;
    }
    if (covered > UNION_LIMIT[family]) refuse();
  }
  return list;
}
let trustedCache: { value: string | undefined; list: BlockList | null } = { value: undefined, list: null };
/** The parsed list of `value`, kept for the last value read; a list that does not parse trusts nothing. */
function trustedProxies(value: string): BlockList | null {
  if (trustedCache.value !== value) {
    let list: BlockList | null = null;
    try {
      list = parseTrustedProxies(value);
    } catch {
      // The host refuses such a value at start (productionProblems); a request fails closed.
    }
    trustedCache = { value, list };
  }
  return trustedCache.list;
}

/** Accept bare IPs, IPv4 with a port, and bracketed IPv6 with or without a port. Keep the zone for trust matching. */
function forwardedAddress(entry: string): string | undefined {
  if (ipFamily(withoutZone(entry))) return entry;
  const bracketed = /^\[([^\]]+)\](?::([0-9]{1,5}))?$/.exec(entry);
  const parts = bracketed ?? /^([0-9.]+):([0-9]{1,5})$/.exec(entry);
  if (!parts?.[1] || (parts[2] !== undefined && Number(parts[2]) > 65535)) return undefined;
  const address = withoutZone(parts[1]);
  return ipFamily(address) === (bracketed ? 6 : 4) ? parts[1] : undefined;
}

/** Read RFC 7239 delimiters from the right, leaving delimiters inside quoted strings alone. */
function* forwardedParts(value: string, separator: ',' | ';'): Generator<string> {
  let end = value.length;
  let quoted = false;
  for (let i = end - 1; i >= 0; i -= 1) {
    if (value[i] === '"') {
      let start = i;
      while (value[start - 1] === '\\') start -= 1;
      if ((i - start) % 2 === 0) quoted = !quoted;
      i = start;
    } else if (!quoted && value[i] === separator) {
      yield value.slice(i + 1, end).trim();
      end = i;
    }
  }
  yield value.slice(0, end).trim();
}

const FORWARDED_PAIR = /^([!#$%&'*+.^_`|~0-9A-Za-z-]+)\s*=\s*(.*)$/;
const FORWARDED_QUOTED = /^"(?:[^"\\]|\\.)*"$/;

function forwardedFor(entry: string): string | undefined {
  let address: string | undefined;
  for (const part of forwardedParts(entry, ';')) {
    if (part === '') continue;
    const match = FORWARDED_PAIR.exec(part);
    if (!match?.[1] || match[2] === undefined) return undefined;
    if (match[1].toLowerCase() !== 'for') continue;
    if (address !== undefined) return undefined;
    const value = match[2];
    const quoted = FORWARDED_QUOTED.test(value);
    address = forwardedAddress(quoted ? value.slice(1, -1).replace(/\\(.)/g, '$1') : value);
    if (address === undefined) return undefined;
  }
  return address;
}

/**
 * The address a rate limit keys on. For a peer listed in `LUXEL_TRUST_PROXY`, read X-Forwarded-For (or
 * Forwarded when X-Forwarded-For is absent) from the right and stop at the first unlisted hop. A malformed
 * entry uses the last trusted hop's separate unparseable bucket. Unlisted peers use their socket address.
 */
export function clientAddress(req: IncomingMessage, trusted: string | undefined = process.env['LUXEL_TRUST_PROXY']): string {
  const address = resolveClientAddress(req, trusted);
  return typeof address === 'string' ? canonicalAddress(address) : address.unparseable;
}

function resolveClientAddress(req: IncomingMessage, trusted: string | undefined): string | { unparseable: string } {
  const peer = req.socket.remoteAddress ?? 'unknown';
  const list = typeof trusted === 'string' ? trustedProxies(trusted) : null;
  const trustedHop = (address: string): string | undefined => {
    if (list === null) return undefined;
    // unmapped preserves zones, which ipFamily rejects for trust matching.
    const plain = unmapped(address);
    const family = ipFamily(plain);
    return family !== 0 && list.check(plain, `ipv${family}`) ? plain : undefined;
  };
  let hop = trustedHop(peer);
  if (hop === undefined) return peer;
  const xff = req.headers['x-forwarded-for'];
  const forwarded = xff ?? req.headers.forwarded;
  const value = Array.isArray(forwarded) ? forwarded.join(',') : (forwarded ?? '');
  if (value.trim() === '') return hop;
  const entries = xff === undefined ? forwardedParts(value, ',') : value.split(',').reverse();
  const parse = xff === undefined ? forwardedFor : forwardedAddress;
  for (const entry of entries) {
    const address = parse(entry.trim());
    if (address === undefined) {
      const key = ipFamily(hop) === 6 ? addressNumber(hop, 6).toString(16).padStart(32, '0') : hop;
      return { unparseable: `unparseable@${key}` };
    }
    const next = trustedHop(address);
    if (next === undefined) return address;
    hop = next;
  }
  return hop;
}

/** Extract IPv4 from the embedded forms recognised for rate limiting. */
function embeddedIPv4(n: bigint): bigint | undefined {
  const prefix = n >> 32n;
  // Mapped, SIIT, NAT64 well-known and local-use /96, and IPv4-compatible (excluding :: and ::1).
  if (prefix === IPV4_MAPPED_PREFIX || prefix === 0xffff_0000n || prefix === 0x0064_ff9b_0000_0000_0000_0000n
    || prefix === 0x0064_ff9b_0001_0000_0000_0000n || (prefix === 0n && n > 1n)) {
    return n & IPV4_MASK;
  }
  if (n >> 96n === 0x2001_0000n) return ~n & IPV4_MASK; // Teredo's obfuscated client address.
  if (n >> 112n === 0x2002n) return (n >> 80n) & IPV4_MASK; // 6to4's IPv4 precedes the subnet ID.
  return undefined;
}

/**
 * Group IPv6 by /64 and IPv4 (including embedded addresses) by address. Malformed addresses share one key.
 */
export function addressGroup(input: string): string {
  const address = withoutZone(input);
  const family = ipFamily(address);
  if (family === 0) return '0:0:0:0::/64';
  if (family === 4) return address;
  const n = addressNumber(address, 6);
  const v4 = embeddedIPv4(n);
  if (v4 !== undefined) return ipv4Address(v4);
  return `${[112n, 96n, 80n, 64n].map((shift) => ((n >> shift) & 0xffffn).toString(16)).join(':')}::/64`;
}

/** Rate-limit the resolved client, retaining the per-proxy key for malformed forwarding entries. */
export function clientAddressGroup(req: IncomingMessage, trusted: string | undefined = process.env['LUXEL_TRUST_PROXY']): string {
  const address = resolveClientAddress(req, trusted);
  return typeof address === 'string' ? addressGroup(address) : address.unparseable;
}

/* ------------------------------------------------------------------ */
/* Request scope                                                       */
/* ------------------------------------------------------------------ */

/**
 * `credentials`: the verified identity token and its signature, the incoming session cookie and the active session ID,
 * screened in dynamic answers.
 * `protected`: what no error envelope may echo: the request's cookie and bearer values, and every session id it
 * resolved, opened, rotated or closed, with their store keys (registered before routing and before any store call).
 */
interface RequestScope {
  readonly id: string;
  readonly started: number;
  route: string;
  readonly credentials: string[];
  readonly protected: Set<string>;
}
const scope = new AsyncLocalStorage<RequestScope>();
const PROTECT_MIN = 8;
const IDENTITY_HEADERS = ['authorization', 'x-forwarded-access-token', 'cf-access-jwt-assertion'];

export const requestScope = (): RequestScope | undefined => scope.getStore();

/** Runs `fn` as one request (a nested call keeps the outer scope); `req` registers what it carries. */
export function withRequest<T>(fn: () => T, init: { req?: IncomingMessage; credentials?: readonly string[] } = {}): T {
  if (scope.getStore()) {
    if (init.req) protectIncoming(init.req);
    return fn();
  }
  const store: RequestScope = { id: newRequestId(), started: performance.now(), route: 'unmatched', credentials: [], protected: new Set() };
  return scope.run(store, () => {
    for (const secret of init.credentials ?? []) addCredential(secret);
    if (init.req) protectIncoming(init.req);
    return fn();
  });
}

/** S1k (ADR-065 §16), kept for callers that set the request's credentials themselves (tests, an embedding server). */
export function withLogSecrets<T>(secrets: readonly string[], fn: () => T): T {
  const outer = scope.getStore();
  if (!outer) return withRequest(fn, { credentials: secrets });
  for (const secret of secrets) addCredential(secret);
  return fn();
}

export function markRoute(route: string): void {
  const store = scope.getStore();
  // Cover fix NB2: a matched key that is not a loggable route (one holding a credential-shaped run) is "unmatched".
  if (store) store.route = routeLabel(route);
}

export function protect(...values: readonly unknown[]): void {
  const store = scope.getStore();
  if (!store) return;
  for (const value of values) if (typeof value === 'string' && value.length >= PROTECT_MIN) store.protected.add(value);
}

/** A session id, whatever its length, and its store key. */
export function protectSession(id: unknown): void {
  if (typeof id === 'string' && id) scope.getStore()?.protected.add(id).add(hashSessionId(id));
}

/** Every cookie value (any name) and its store key. */
export function protectCookies(header: string | undefined): void {
  for (const part of (header ?? '').split(';')) {
    const at = part.indexOf('=');
    if (at !== -1 && part.slice(at + 1).trim().length >= PROTECT_MIN) protectSession(part.slice(at + 1).trim());
  }
}

export function protectIncoming(req: IncomingMessage): void {
  protectCookies(req.headers.cookie);
  for (const name of IDENTITY_HEADERS) {
    for (const value of [req.headers[name] ?? []].flat()) {
      const bearer = value.replace(/^\s*Bearer\s+/i, '').trim();
      protect(value, bearer, ...bearer.split('.'));
    }
  }
}

/** Register the whole credential and the segments that should also be screened on their own. */
export function addCredential(secret: string, segments?: readonly string[]): void {
  const store = scope.getStore();
  if (!store || secret.length < 16) return;
  const allSegments = secret.split('.');
  for (const part of [secret, ...(segments ?? allSegments)]) if (part.length >= 16 && !store.credentials.includes(part)) store.credentials.push(part);
  protect(secret, ...allSegments);
}

/** Register the cookie before routing, including requests that never resolve a session. */
export function addSessionCookieCredential(header: string | undefined): void {
  const id = readSessionCookie(header);
  if (id !== null) addCredential(id, []);
}

const textOf = (body: string | Uint8Array): string => (typeof body === 'string' ? body : Buffer.from(body.buffer, body.byteOffset, body.byteLength).toString('utf8'));

/**
 * S1l (ADR-065 §17): whether a response body holds the current request's credential. Every dynamic body
 * luxel-host writes is checked before it is compressed or sent: a hit refuses the response.
 */
export function holdsRequestSecret(body: string | Uint8Array): boolean {
  const secrets = scope.getStore()?.credentials;
  if (!secrets || secrets.length === 0) return false;
  const text = textOf(body);
  return secrets.some((secret) => text.includes(secret));
}

/** Decision (a): whether serialized bytes hold a protected value of the current request (raw or JSON-escaped). */
export function holdsProtected(body: string | Uint8Array): boolean {
  const store = scope.getStore();
  if (!store || (store.protected.size === 0 && store.credentials.length === 0)) return false;
  const text = textOf(body);
  for (const value of [...store.protected, ...store.credentials]) if (text.includes(value) || text.includes(JSON.stringify(value).slice(1, -1))) return true;
  return false;
}

/* ------------------------------------------------------------------ */
/* Responses                                                           */
/* ------------------------------------------------------------------ */

/**
 * Dynamic JSON is compressed with the SAME rule as the lab's shared server
 * (examples/shared/server/server.mjs, compressDynamic): only 200 responses of at
 * least 1 KiB, Brotli quality 4 if accepted, else gzip level 6. Benchmark fairness.
 */
export const COMPRESS_MIN_BYTES = 1024;

export function sendJson(res: ServerResponse, status: number, body: unknown, headers: Record<string, string | string[]> = {}): void {
  sendDynamic(res, status, Buffer.from(JSON.stringify(body)), 'application/json; charset=utf-8', headers);
}

/** Two header sets as one: a header in both (Set-Cookie) keeps every value, app values first. */
function mergeHeaders(framework: Record<string, string | string[]>, app: Record<string, string | string[]>): Record<string, string | string[]> {
  const out: Record<string, string | string[]> = { ...framework };
  for (const [name, value] of Object.entries(app)) {
    const same = Object.keys(out).find((k) => k.toLowerCase() === name.toLowerCase());
    if (same === undefined) out[name] = value;
    else {
      out[same] = [value, out[same] as string | string[]].flat();
    }
  }
  return out;
}

/**
 * S1r (ADR-065 §23): the scan `sendDynamic` makes, on its own: whether a response's body or an app-supplied header holds
 * the request's credential. Callers that admit a held open run it FIRST (scan, then the credential check, then the
 * admission and its cookie, then the write): a response refused by the scan never admits.
 */
export function responseHoldsRequestSecret(payload: string | Uint8Array, appHeaders: Record<string, string | string[]> = {}): boolean {
  return holdsRequestSecret(payload) || Object.values(appHeaders).some((value) => [value].flat().some((one) => holdsRequestSecret(String(one))));
}

export const EVENT_REFRESH_ENVELOPE = encodeErrorResponse({ code: 'INTERNAL', message: 'The change may have been saved. Reload the page.', recovery: 'refresh' });

/**
 * Any per-request body (JSON, filled pages): no-store by default, compressed with the rule above.
 * An adapter's event answer can reach this final screen after a commit, so a hit asks for refresh.
 */
export function sendDynamic(
  res: ServerResponse,
  status: number,
  payload: Buffer,
  contentType: string,
  frameworkHeaders: Record<string, string | string[]> = {},
  appHeaders: Record<string, string | string[]> = {},
  eventAnswer = false,
): void {
  // S1l (ADR-065 §17): before anything is compressed or written, the response must not hold the request's credential.
  // S1n (ADR-065 §19): the body AND every header value app code supplied (an adapter's Set-Cookie, a Location, any
  // custom header), before writeHead. S1o (ADR-065 §20): only those. The framework's own headers (`frameworkHeaders`:
  // CSP, Trusted Types, framing, referrer, HSTS, its cookies…) are never examined and never dropped.
  const leaking = Object.entries(appHeaders).filter(([, value]) => [value].flat().some((one) => holdsRequestSecret(String(one))));
  const headers = mergeHeaders(frameworkHeaders, appHeaders);
  if (holdsRequestSecret(payload) || leaking.length > 0) {
    jsonLogger('error', 'luxel.response.refused', { reason: 'credential-in-body', where: leaking.length ? 'headers' : 'body', count: leaking.length, reqId: requestScope()?.id, ...(eventAnswer ? { committed: 'possible' } : {}) });
    const json = contentType.startsWith('application/json');
    const body = Buffer.from(eventAnswer ? EVENT_REFRESH_ENVELOPE : json ? '{"e":"INTERNAL","m":"Error interno.","r":"retry"}' : 'Internal Server Error');
    // S1m (ADR-065 §18): the security policy the caller gave (CSP, Trusted Types, framing, referrer…) is kept, and so
    // is a session cookie (the request was admitted; only its body is refused). What described the refused body, or
    // a cache validator for it, is dropped.
    // S1n: an app-supplied header value holding the credential is never sent (one cookie of several is dropped alone).
    const dropped = new Set(['content-type', 'content-length', 'content-encoding', 'etag', 'last-modified', 'vary', 'cache-control']);
    const cleanApp: Record<string, string | string[]> = {};
    for (const [name, value] of Object.entries(appHeaders)) {
      if (Array.isArray(value)) {
        const clean = value.filter((one) => !holdsRequestSecret(String(one)));
        if (clean.length) cleanApp[name] = clean;
      } else if (!holdsRequestSecret(String(value))) cleanApp[name] = value;
    }
    const kept = Object.fromEntries(Object.entries(mergeHeaders(frameworkHeaders, cleanApp)).filter(([name]) => !dropped.has(name.toLowerCase())));
    res.writeHead(500, { ...kept, 'Content-Type': json ? 'application/json; charset=utf-8' : 'text/plain; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', 'Content-Length': String(body.length) });
    res.end(res.req?.method === 'HEAD' ? undefined : body);
    return;
  }
  const accepted = String(res.req?.headers['accept-encoding'] ?? '')
    .split(',')
    .map((part) => part.trim().split(';')[0]);
  const encoding =
    status === 200 && payload.length >= COMPRESS_MIN_BYTES ? (accepted.includes('br') ? 'br' : accepted.includes('gzip') ? 'gzip' : null) : null;
  const vary = [headers['Vary'], encoding ? 'Accept-Encoding' : undefined].flat().filter(Boolean).join(', ');
  // A framework ETag enables revalidation after the credential scan. Each encoding has its own tag.
  const baseEtag = frameworkHeaders['ETag'];
  const etag = typeof baseEtag === 'string' && encoding ? `${baseEtag.slice(0, -1)}-${encoding}"` : baseEtag;
  const responseHeaders = {
    'Cache-Control': 'no-store',
    ...headers,
    ...(vary ? { Vary: vary } : {}),
    ...(typeof etag === 'string' ? { ETag: etag } : {}),
  };
  if (status === 200 && typeof etag === 'string' && res.req?.headers['if-none-match'] === etag) {
    res.writeHead(304, responseHeaders).end();
    return;
  }
  const sent = timing().span('compress', () =>
    encoding === 'br' ? brotliCompressSync(payload, { params: { [zlib.BROTLI_PARAM_QUALITY]: 4 } }) : encoding === 'gzip' ? gzipSync(payload, { level: 6 }) : payload,
  );
  res.writeHead(status, {
    'Content-Type': contentType,
    ...responseHeaders,
    ...(encoding ? { 'Content-Encoding': encoding } : {}),
    'Content-Length': String(sent.length),
  });
  res.end(res.req?.method === 'HEAD' ? undefined : sent);
}

/**
 * Sprint 11 (H-PROVENANCE, ADR-048): builds an operator has revoked, by build digest (sha256 of the
 * signed provenance, hex). A host whose own build is listed stops serving (503 on every request,
 * /healthz included) within one poll; `shared` is true when every node reads the same list (several
 * nodes need it in production; @luxel-framework/postgres has one).
 */
export interface RevocationList {
  readonly kind: string;
  readonly shared: boolean;
  /** The revoked digests (64 hex characters each). */
  list(): Promise<readonly string[]>;
  /**
   * 0.6.0 (ADR-075 A1.5): `by` is the operator's self-declared label, for a list that keeps an audit. Optional, so a
   * list written against the earlier contract keeps working and records nothing.
   */
  revoke(digest: string, by?: { readonly actor?: string }): Promise<void>;
}

export const BUILD_DIGEST = /^[0-9a-f]{64}$/;

/** One process. `initial`: digests revoked before start-up (e.g. from LUXEL_REVOKED_BUILDS). */
export function createMemoryRevocationList(initial: readonly string[] = []): RevocationList {
  const revoked = new Set(initial.filter((d) => BUILD_DIGEST.test(d)));
  return {
    kind: 'memory',
    shared: false,
    list: async () => [...revoked],
    async revoke(digest) {
      if (!BUILD_DIGEST.test(digest)) throw new Error('a build digest is 64 hex characters');
      revoked.add(digest);
    },
  };
}

/**
 * Sprint 12 (SEC-S12): the names luxel-host answers to. `LUXEL_HOSTS` lists host names (no scheme,
 * no port, no wildcard), separated by commas; compared without the port and without case. Required in
 * production; elsewhere checked only when set. Another Host (DNS rebinding, a shared IP answering for
 * another site, cache poisoning through Host) gets 421 before anything else runs.
 */
const HOST_NAME = /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*$|^\[[0-9a-f:.]{2,45}\]$/;
export function parseAllowedHosts(value: string | undefined): Set<string> | null {
  if (value === undefined) return null;
  const names = value.split(',').map((n) => n.trim().toLowerCase());
  if (names.length === 0 || names.some((n) => n === '' || !HOST_NAME.test(n))) throw new Error('LUXEL_HOSTS must list host names separated by commas (no scheme, port or wildcard), for example app.example.com,www.example.com');
  return new Set(names);
}
/** The Host header's name without its port, lower-cased; '' when there is none or it is malformed. */
export function hostName(header: string | string[] | undefined): string {
  const value = ((Array.isArray(header) ? header[0] : header) ?? '').trim().toLowerCase();
  const name = value.startsWith('[') ? value.slice(0, value.indexOf(']') + 1) : value.replace(/:[0-9]{1,5}$/, '');
  return HOST_NAME.test(name) ? name : '';
}

/**
 * Sprint 12 (red team RT-13): text normalization of an input. Zero-width characters (U+200B–U+200D,
 * U+2060, U+FEFF) and control characters other than tab and line breaks are removed, then the text is
 * put in Unicode normal form NFC or NFKC (NFKC also folds look-alike compatibility forms such as
 * full-width letters). Applied by the gateway before the sign-in limits and before any adapter.
 */
export type TextNormalization = 'NFC' | 'NFKC' | 'none';
// Built from a string, as the protocol's grammar does: the control-character ranges are the point here.
// biome-ignore lint/complexity/useRegexLiterals: a literal with these escapes trips noControlCharactersInRegex, and they are intended.
const INVISIBLE = new RegExp('[\\u200B-\\u200D\\u2060\\uFEFF\\u0000-\\u0008\\u000B\\u000C\\u000E-\\u001F\\u007F-\\u009F]', 'g');
export function normalizeText(value: string, mode: TextNormalization): string {
  return mode === 'none' ? value : value.replace(INVISIBLE, '').normalize(mode);
}

