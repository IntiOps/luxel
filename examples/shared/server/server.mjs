#!/usr/bin/env node
// Production server for every benchmark example (one per container).
//
//   node server.mjs <dist-dir> [routes.mjs]      PORT (default 8080)
//
// routes.mjs (optional, or LUXEL_ROUTES) exports `handle(req, res) → Promise<boolean>`
// for an example's own server-rendered routes (05-htmx); it runs after the
// shared API and before static files.
//
// Two modes, detected from the build output:
//   - Static (dist/index.html, or one index.html per directory): protected
//     routes need a session — without one, 302 to /login before any HTML is
//     sent. `/x` serves dist/x/index.html if it exists, else dist/index.html (SPA).
//   - Astro SSR (dist/server/entry.mjs): static files from dist/client, pages
//     rendered by Astro's handler. Astro's own middleware guards the pages.
//
// Same rules for every example, so they differ only in frontend architecture:
//   - static files read once at startup and precompressed (brotli 11 + gzip 9);
//   - per-request HTML/JSON (SSR pages, API) compressed on the fly at CDN-like levels
//     (brotli 4 / gzip 6), as Cloudflare would in production;
//   - hashed assets (/assets/ from Vite, /_astro/ from Astro) immutable;
//   - the same baseline security headers, and a CSP per mode (below; a routes
//     module may set its own, LUXEL_CSP overrides everything);
//   - auth + data API and the login/logout forms from api.mjs; /healthz probe.
// Dependencies: only Node built-ins (and the Astro bundle in SSR mode).

import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { extname, join, relative, resolve, sep } from 'node:path';
import { pathToFileURL } from 'node:url';
import { brotliCompressSync, constants as zlib, createBrotliCompress, createGzip, gzipSync } from 'node:zlib';
import { handleAppRequest } from './api.mjs';
import { getSession } from './session.mjs';
import { handleTimingRequest, timing } from './timing.mjs';

const root = resolve(process.argv[2] ?? 'dist');
const port = Number(process.env.PORT ?? 8080);

const astroEntry = join(root, 'server', 'entry.mjs');
const mode = existsSync(astroEntry) ? 'astro-ssr' : 'spa';
const staticRoot = mode === 'astro-ssr' ? join(root, 'client') : root;

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.txt': 'text/plain; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
};
const COMPRESSIBLE = new Set(['.html', '.js', '.mjs', '.css', '.json', '.svg', '.txt', '.map']);
const IMMUTABLE_PREFIXES = ['/assets/', '/_astro/'];

const BASE_HEADERS = {
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'strict-origin-when-cross-origin',
  'X-Frame-Options': 'DENY',
  'Permissions-Policy': 'camera=(), microphone=(), geolocation=(), payment=(), usb=()',
};
// Sprint 8 (ADR-030): a build may declare extra document headers in <dist>/document-headers.json.
// The CSS control variants (dist-css) declare Cross-Origin-Opener-Policy: same-origin, the header
// Luxel pages send, so verdicts against them compare the same security headers. API responses drop
// it like every document-only header (api-headers.mjs). Only names from this list are accepted.
const DOCUMENT_HEADER_NAMES = new Set(['Cross-Origin-Opener-Policy']);
const documentHeadersFile = join(root, 'document-headers.json');
if (existsSync(documentHeadersFile)) {
  for (const [name, value] of Object.entries(JSON.parse(readFileSync(documentHeadersFile, 'utf8')))) {
    if (!DOCUMENT_HEADER_NAMES.has(name) || typeof value !== 'string') throw new Error(`server: ${documentHeadersFile}: header "${name}" is not allowed`);
    BASE_HEADERS[name] = value;
  }
}

// Static mode (01 SPA, 04 vanilla): only same-origin files, no inline script or
// style, and Trusted Types on (neither app uses an HTML sink).
const STATIC_CSP = [
  "default-src 'none'",
  "script-src 'self'",
  "style-src 'self'",
  "img-src 'self'",
  "font-src 'self'",
  "connect-src 'self'",
  "base-uri 'none'",
  "form-action 'self'",
  "frame-ancestors 'none'",
  "object-src 'none'",
  "require-trusted-types-for 'script'",
  "trusted-types 'none'",
].join('; ');
// Astro mode: script-src / style-src (with the hashes of Astro's inline scripts
// and styles) come in Astro's own <meta> CSP (security.csp in astro.config).
// The header adds what a <meta> cannot express.
const ASTRO_HEADER_CSP = "frame-ancestors 'none'; base-uri 'none'; object-src 'none'; form-action 'self'";

/**
 * @typedef {{ type: string, etag: string, cacheControl: string,
 *             identity: Buffer, br?: Buffer, gzip?: Buffer }} Asset
 */

/** @type {Map<string, Asset>} */
const assets = new Map();

/** @param {string} dir */
function* walk(dir) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) yield* walk(full);
    else if (entry.isFile()) yield full;
  }
}

for (const file of walk(staticRoot)) {
  if (file === documentHeadersFile) continue;
  const urlPath = '/' + relative(staticRoot, file).split(sep).join('/');
  const ext = extname(file).toLowerCase();
  const identity = readFileSync(file);
  /** @type {Asset} */
  const asset = {
    type: MIME[/** @type {keyof typeof MIME} */ (ext)] ?? 'application/octet-stream',
    etag: `"${createHash('sha1').update(identity).digest('base64url')}"`,
    cacheControl: IMMUTABLE_PREFIXES.some((p) => urlPath.startsWith(p))
      ? 'public, max-age=31536000, immutable'
      : 'no-cache',
    identity,
  };
  if (COMPRESSIBLE.has(ext) && identity.length >= 512) {
    asset.br = brotliCompressSync(identity, {
      params: { [zlib.BROTLI_PARAM_QUALITY]: 11, [zlib.BROTLI_PARAM_SIZE_HINT]: identity.length },
    });
    asset.gzip = gzipSync(identity, { level: 9 });
  }
  assets.set(urlPath, asset);
}

const routesPath = process.argv[3] ?? process.env.LUXEL_ROUTES;
/** @type {{ handle: (req: import('node:http').IncomingMessage, res: import('node:http').ServerResponse) => Promise<boolean> } | undefined} */
const routes = routesPath ? await import(pathToFileURL(resolve(routesPath)).href) : undefined;

/** @type {((req: any, res: any, next: (err?: unknown) => void) => void) | undefined} */
let astroHandler;
if (mode === 'astro-ssr') {
  ({ handler: astroHandler } = await import(pathToFileURL(astroEntry).href));
} else if (!routes && ![...assets.keys()].some((path) => path.endsWith('/index.html'))) {
  console.error(`server: ${root} has no index.html — build the example first.`);
  process.exit(1);
}

/** @param {string | undefined} header */
function pickEncoding(header = '') {
  const accepted = header.split(',').map((part) => part.trim().split(';')[0]);
  if (accepted.includes('br')) return 'br';
  if (accepted.includes('gzip')) return 'gzip';
  return 'identity';
}

/**
 * @param {import('node:http').IncomingMessage} req
 * @param {import('node:http').ServerResponse} res
 * @param {Asset} asset
 */
function serveAsset(req, res, asset, extraHeaders = {}) {
  res.setHeader('Content-Type', asset.type);
  res.setHeader('Cache-Control', asset.cacheControl);
  res.setHeader('ETag', asset.etag);
  for (const [name, value] of Object.entries(extraHeaders)) res.setHeader(name, value);
  if (asset.br) res.appendHeader('Vary', 'Accept-Encoding');

  if (req.headers['if-none-match'] === asset.etag) {
    res.writeHead(304);
    res.end();
    return;
  }
  const encoding = asset.br ? pickEncoding(req.headers['accept-encoding']) : 'identity';
  const body = encoding === 'br' ? asset.br : encoding === 'gzip' ? asset.gzip : asset.identity;
  if (encoding !== 'identity') res.setHeader('Content-Encoding', encoding);
  res.setHeader('Content-Length', /** @type {Buffer} */ (body).length);
  res.writeHead(200);
  res.end(req.method === 'HEAD' ? undefined : body);
}

/**
 * Compresses dynamic 200 responses (HTML/JSON written by Astro or the API) on
 * the fly, the way a CDN does. Static assets set their own Content-Encoding and
 * are left alone. Patches writeHead/write/end, like the `compression` middleware.
 * @param {import('node:http').IncomingMessage} req
 * @param {import('node:http').ServerResponse} res
 */
function compressDynamic(req, res) {
  const encoding = pickEncoding(req.headers['accept-encoding']);
  if (encoding === 'identity' || req.method === 'HEAD') return;
  const original = { writeHead: res.writeHead, write: res.write, end: res.end };
  /** @type {import('node:zlib').BrotliCompress | import('node:zlib').Gzip | null} */
  let stream = null;

  res.writeHead = function writeHead(status, reason, headers) {
    if (typeof reason === 'object' && reason !== null) {
      headers = reason;
      reason = undefined;
    }
    if (Array.isArray(headers)) {
      for (let i = 0; i < headers.length; i += 2) res.appendHeader(String(headers[i]), headers[i + 1]);
    } else if (headers) {
      for (const [name, value] of Object.entries(headers)) if (value !== undefined) res.setHeader(name, value);
    }
    const type = String(res.getHeader('content-type') ?? '');
    const length = Number(res.getHeader('content-length') ?? Infinity);
    if (status === 200 && /^(text\/html|application\/json)/.test(type) && !res.getHeader('content-encoding') && length >= 1024) {
      stream =
        encoding === 'br'
          ? createBrotliCompress({ params: { [zlib.BROTLI_PARAM_QUALITY]: 4 } })
          : createGzip({ level: 6 });
      res.removeHeader('content-length');
      res.setHeader('Content-Encoding', encoding);
      res.appendHeader('Vary', 'Accept-Encoding');
      stream.on('data', (chunk) => original.write.call(res, chunk));
      stream.on('end', () => original.end.call(res));
    }
    return typeof reason === 'string' ? original.writeHead.call(res, status, reason) : original.writeHead.call(res, status);
  };
  // Sprint 8 (early flush): a route that writes the document's head before its data query calls
  // res.flushEarly() so the compressor emits what it holds instead of waiting for more.
  /** @type {any} */ (res).flushEarly = () => {
    if (!res.headersSent) res.writeHead(res.statusCode);
    if (stream) stream.flush(encoding === 'br' ? zlib.BROTLI_OPERATION_FLUSH : zlib.Z_SYNC_FLUSH);
  };
  // Sprint 8 (streaming, ADR-031): what a page writes before it pauses (e.g. its head, before the
  // data query) leaves at once. Writes made in one turn of the event loop are compressed together;
  // when the writer pauses (setImmediate runs only after pending I/O), the compressor is flushed. A
  // response written without a pause is compressed exactly as before.
  let flushScheduled = false;
  const scheduleFlush = () => {
    if (flushScheduled) return;
    flushScheduled = true;
    setImmediate(() => {
      flushScheduled = false;
      if (stream && !stream.writableEnded) stream.flush(encoding === 'br' ? zlib.BROTLI_OPERATION_FLUSH : zlib.Z_SYNC_FLUSH);
    });
  };
  res.write = function write(chunk, ...rest) {
    if (!res.headersSent) res.writeHead(res.statusCode);
    if (!stream) return original.write.call(res, chunk, ...rest);
    if (chunk !== undefined && chunk !== null) stream.write(chunk);
    scheduleFlush();
    return true;
  };
  res.end = function end(chunk, ...rest) {
    if (!res.headersSent) res.writeHead(res.statusCode);
    if (!stream) return original.end.call(res, chunk, ...rest);
    // ADR-021 (only with LUXEL_SERVER_TIMING=1): from the response's end to the compressor's.
    const compressed = stream;
    void timing().span('compress', () => new Promise((resolve) => compressed.once('end', resolve)));
    if (chunk !== undefined && chunk !== null && typeof chunk !== 'function') stream.end(chunk);
    else stream.end();
    return res;
  };
}

/** @param {import('node:http').ServerResponse} res @param {string} location */
function redirect(res, location) {
  res.writeHead(302, { Location: location, 'Cache-Control': 'no-store', 'Content-Length': 0 });
  res.end();
}

/** @param {import('node:http').ServerResponse} res */
function notFound(res) {
  if (res.headersSent) return;
  res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end('Not Found');
}

const CSP = process.env.LUXEL_CSP ?? (mode === 'astro-ssr' ? ASTRO_HEADER_CSP : STATIC_CSP);

const server = createServer((req, res) => timing().request(res, () => handle(req, res)));

function handle(req, res) {
  if (handleTimingRequest(req, res)) return;
  for (const [name, value] of Object.entries(BASE_HEADERS)) res.setHeader(name, value);
  res.setHeader('Content-Security-Policy', CSP);
  compressDynamic(req, res);

  if (handleAppRequest(req, res)) return;

  let pathname;
  try {
    pathname = decodeURIComponent((req.url ?? '/').split('?')[0] ?? '/');
  } catch {
    res.writeHead(400).end();
    return;
  }

  if (pathname === '/healthz') {
    res.writeHead(200, { 'Content-Type': 'text/plain', 'Cache-Control': 'no-store' });
    res.end('ok');
    return;
  }

  if (routes) {
    routes.handle(req, res).then(
      (handled) => {
        if (!handled) serveStatic(req, res, pathname);
      },
      (error) => {
        console.error('routes:', error);
        if (!res.headersSent) res.writeHead(500, { 'Content-Type': 'text/plain', 'Cache-Control': 'no-store' });
        res.end('Internal Server Error');
      },
    );
    return;
  }
  serveStatic(req, res, pathname);
}

/**
 * @param {import('node:http').IncomingMessage} req
 * @param {import('node:http').ServerResponse} res
 * @param {string} pathname
 */
function serveStatic(req, res, pathname) {
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    res.writeHead(405, { Allow: 'GET, HEAD', 'Content-Type': 'text/plain' });
    res.end('Method Not Allowed');
    return;
  }

  const asset = assets.get(pathname);
  if (asset && !pathname.endsWith('/index.html')) {
    serveAsset(req, res, asset);
    return;
  }

  if (astroHandler) {
    astroHandler(req, res, () => notFound(res));
    return;
  }

  // SPA: every extension-less path is an app route; only /login is public.
  if (extname(pathname) !== '') {
    notFound(res);
    return;
  }
  const signedIn = Boolean(getSession(req.headers.cookie)?.user);
  if (pathname === '/login' && signedIn) return redirect(res, '/');
  if (pathname !== '/login' && !signedIn) return redirect(res, '/login');
  // The page holds no user data, but the answer depends on the cookie.
  const page = assets.get(pathname === '/' ? '/index.html' : `${pathname.replace(/\/+$/, '')}/index.html`) ?? assets.get('/index.html');
  if (!page) return notFound(res);
  serveAsset(req, res, page, { Vary: 'Cookie' });
}

server.keepAliveTimeout = 65_000; // longer than the Envoy / Cloudflare idle timeouts
server.listen(port, () => {
  const total = [...assets.values()].reduce((sum, a) => sum + a.identity.length, 0);
  console.log(`server: ${mode}, ${assets.size} static files (${(total / 1024).toFixed(1)} kB) from ${staticRoot} on :${port}`);
});

for (const signal of ['SIGTERM', 'SIGINT']) {
  process.on(signal, () => server.close(() => process.exit(0)));
}
