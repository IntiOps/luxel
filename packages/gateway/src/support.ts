// Small pieces the gateway needs: security headers, Origin check, bounded
// body reading, a token-bucket rate limiter and a redacting structured logger.
import type { IncomingMessage, ServerResponse } from 'node:http';
import { brotliCompressSync, gzipSync, constants as zlib } from 'node:zlib';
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
}

/** In-memory token buckets, one per key (session or client address). One process. */
export function createRateLimiter({ capacity, refillPerSecond }: RateLimitOptions): MemoryRateLimiter {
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
    take(key: string, now = Date.now()): RateLimitResult {
      const bucket = buckets.get(key) ?? { tokens: capacity, updatedAt: now };
      bucket.tokens = Math.min(capacity, bucket.tokens + ((now - bucket.updatedAt) / 1000) * refillPerSecond);
      bucket.updatedAt = now;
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

/**
 * The address a rate limit keys on. Behind a proxy every request comes from the proxy, so with
 * `LUXEL_TRUST_PROXY=1` the host takes the LAST address of X-Forwarded-For (the one the proxy in
 * front appended). Only for a host that is reachable through that proxy alone.
 */
export function clientAddress(req: IncomingMessage, trustProxy = process.env['LUXEL_TRUST_PROXY'] === '1'): string {
  if (trustProxy) {
    const forwarded = req.headers['x-forwarded-for'];
    const last = (Array.isArray(forwarded) ? forwarded.join(',') : (forwarded ?? '')).split(',').pop()?.trim();
    if (last && /^[0-9A-Fa-f:.]{2,45}$/.test(last)) return last;
  }
  return req.socket.remoteAddress ?? 'unknown';
}

/**
 * Sprint 11 (red team RT-5): the key of an address for rate limits. An IPv6 client usually holds a
 * whole /64, so its buckets are per /64; an IPv4-mapped IPv6 address is its IPv4 address.
 */
export function addressGroup(address: string): string {
  const mapped = /^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/i.exec(address);
  if (mapped) return mapped[1] as string;
  if (!address.includes(':')) return address;
  const [head = '', tail = ''] = address.split('::');
  const left = head ? head.split(':') : [];
  const right = tail ? tail.split(':') : [];
  const full = address.includes('::') ? [...left, ...Array(Math.max(0, 8 - left.length - right.length)).fill('0'), ...right] : left;
  return `${full.slice(0, 4).map((h) => (h || '0').toLowerCase().replace(/^0+(?=.)/, '')).join(':')}::/64`;
}

/* ------------------------------------------------------------------ */
/* Logging                                                             */
/* ------------------------------------------------------------------ */

export type LogFields = Record<string, string | number | boolean | null | undefined>;
export type Logger = (level: 'info' | 'warn' | 'error', message: string, fields: LogFields) => void;

/** One JSON line per entry on stdout/stderr. */
export const jsonLogger: Logger = (level, message, fields) => {
  const line = JSON.stringify({ ts: new Date().toISOString(), level, msg: message, ...fields });
  if (level === 'info') process.stdout.write(`${line}\n`);
  else process.stderr.write(`${line}\n`);
};

/** Never log a full token: keep a prefix and the length, enough to correlate. */
export function redact(token: string | undefined | null): string | undefined {
  if (!token) return undefined;
  return `${token.slice(0, 6)}…(${token.length})`;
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

/** Any per-request body (JSON, filled pages): no-store by default, compressed with the rule above. */
export function sendDynamic(res: ServerResponse, status: number, payload: Buffer, contentType: string, headers: Record<string, string | string[]> = {}): void {
  const accepted = String(res.req?.headers['accept-encoding'] ?? '')
    .split(',')
    .map((part) => part.trim().split(';')[0]);
  const encoding =
    status === 200 && payload.length >= COMPRESS_MIN_BYTES ? (accepted.includes('br') ? 'br' : accepted.includes('gzip') ? 'gzip' : null) : null;
  const sent = timing().span('compress', () =>
    encoding === 'br' ? brotliCompressSync(payload, { params: { [zlib.BROTLI_PARAM_QUALITY]: 4 } }) : encoding === 'gzip' ? gzipSync(payload, { level: 6 }) : payload,
  );
  const vary = [headers['Vary'], encoding ? 'Accept-Encoding' : undefined].flat().filter(Boolean).join(', ');
  res.writeHead(status, {
    'Content-Type': contentType,
    'Cache-Control': 'no-store',
    ...headers,
    ...(vary ? { Vary: vary } : {}),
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
  revoke(digest: string): Promise<void>;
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

