// luxel dev: build, serve with luxel-host, rebuild what changed on save and reload the page.
//
// The production path is untouched: luxel-host serves the build in a child process on an internal
// port (dev-host.ts), and a small proxy in front of it adds ONE dev-only script to HTML pages (and
// its hash to the page's CSP), which listens for "reload" on a server-sent event stream. No hot
// module replacement.
//
// Sprint 10:
//   - only what changed is recompiled (createBuildCache: a view whose inputs, config and contract
//     are unchanged is reused; the handlers are bundled again only when their directory changed);
//   - a view or CSS change reloads the host in place (same bindings: in-memory sessions survive);
//     a server change (bindings, handlers, contract, config) starts a new host process, the only
//     way Node loads the new code;
//   - a failed build is shown ON THE PAGE (under its own CSP) until the next good build, and printed in
//     the terminal; cover fix NB3 (allowlist logging): both show diagnostic codes, severities and counts
//     only, never a message, path, source line or exception text (`luxel build` prints the diagnostics);
//   - `luxel dev` refuses to start when LUXEL_ENV=production (it generates a key, injects a script
//     and shows source code: none of that belongs in production).
import { type ChildProcess, fork } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { existsSync, type FSWatcher, readFileSync, watch } from 'node:fs';
import { createServer, type IncomingMessage, request, type ServerResponse } from 'node:http';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildProject, createBuildCache, type Diagnostic, writeBuild } from '@luxel-framework/compiler';

export const DEV_SCRIPT = `(()=>{const s=new EventSource('/_luxel/dev/events');s.onmessage=e=>{if(e.data==='reload')location.reload()}})();\n`;
const DEV_HASH = `sha256-${createHash('sha256').update(DEV_SCRIPT).digest('base64')}`;
const OWNED = ['luxel.config.json', 'manifests', 'pages', 'assets', '.luxel'];
const HOST_ENTRY = join(dirname(fileURLToPath(import.meta.url)), 'dev-host.js');

/** `luxel dev` will not run with LUXEL_ENV=production. */
export class DevRefused extends Error {}

export interface DevServer {
  port: number;
  /** Resolves after the next build finishes (for tests and the reload benchmark). */
  nextBuild(): Promise<boolean>;
  close(): Promise<void>;
}

const escapeHtml = (text: string) => text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;').replaceAll("'", '&#39;');
const ERROR_STYLE = 'body{margin:0;font:15px/1.5 system-ui,sans-serif;background:#1b1f24;color:#e6e6e6}main{max-width:960px;margin:0 auto;padding:32px 20px}h1{font-size:1.3rem;color:#ff8a80;margin:0 0 8px}p{color:#b0b8c1}pre{background:#0f1215;border:1px solid #3a3f45;border-radius:8px;padding:16px;overflow:auto;white-space:pre-wrap;font:13px/1.45 ui-monospace,Menlo,monospace}';
const ERROR_CSP = [
  "default-src 'none'",
  `script-src '${DEV_HASH}'`,
  `style-src 'sha256-${createHash('sha256').update(ERROR_STYLE).digest('base64')}'`,
  "connect-src 'self'",
  "base-uri 'none'",
  "form-action 'none'",
  "frame-ancestors 'none'",
  "require-trusted-types-for 'script'",
  "trusted-types 'none'",
].join('; ');

/**
 * Cover fix NB3 (allowlist logging): what `luxel dev` says of a build's diagnostics, in its terminal and on its error
 * page: each code (a framework code LUXEL-E000, LUXEL-W000 or LUXEL-M000, anything else "uncoded"), its severity and
 * how many times, and the totals. Never a message, a suggestion, a path, a source line or an exception's text: those
 * may quote anything a source file or a failing module holds. `luxel build` prints each diagnostic in full.
 */
export function diagnosticSummary(diagnostics: readonly Diagnostic[]): string {
  const counts = new Map<string, number>();
  let errors = 0;
  for (const d of diagnostics) {
    const severity = d.severity === 'warning' ? 'warning' : 'error';
    if (severity === 'error') errors += 1;
    const code = typeof d.code === 'string' && /^LUXEL-[EWM]\d{3}$/.test(d.code) ? d.code : 'uncoded';
    const key = `${code} ${severity}`;
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  const list = [...counts].map(([key, n]) => `${key} x${n}`).join(', ');
  return `${errors} error(s), ${diagnostics.length - errors} warning(s)${list ? `: ${list}` : ''}. Run \`luxel build\` to see each diagnostic's message and location.`;
}

/** The page shown while the build is broken: the summary as escaped text, nothing else runs. */
export function errorPage(diagnostics: readonly Diagnostic[], text: string): string {
  const count = diagnostics.filter((d) => d.severity === 'error').length;
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Build failed · luxel dev</title><style>${ERROR_STYLE}</style></head><body><main><h1>luxel build failed: ${count} error(s)</h1><p>Fix the build and save: the page reloads by itself. (Development only: luxel dev never runs with LUXEL_ENV=production.)</p><pre>${escapeHtml(text)}</pre></main><script src="/_luxel/dev/reload.js" integrity="${DEV_HASH}"></script></body></html>`;
}
/** A failure the host process reported itself (dev-host.ts sends `startFailure`'s coded text). */
class HostReported extends Error {}

export async function startDev(options: { root: string; port: number; host?: string; log?: (line: string) => void }): Promise<DevServer> {
  if (process.env['LUXEL_ENV'] === 'production') {
    throw new DevRefused('LUXEL_ENV=production: luxel dev is for development only (it generates a key, injects a reload script and shows source code). Run `luxel build` and `luxel-host` in production.');
  }
  const root = resolve(options.root);
  const log = options.log ?? ((line: string) => process.stdout.write(`${line}\n`));
  const env: NodeJS.ProcessEnv = { ...process.env, LUXEL_ENV: 'development', LUXEL_GATEWAY_LOG: process.env['LUXEL_GATEWAY_LOG'] ?? '0' };
  if (!env['LUXEL_VIEW_KEYS']) {
    // Dev only: an ephemeral key, so `luxel dev` runs without setup. Never used by luxel-host itself.
    env['LUXEL_VIEW_KEYS'] = `dev:${randomBytes(32).toString('base64')}`;
    log('luxel dev: LUXEL_VIEW_KEYS not set; using an ephemeral key for this session');
  }
  // Sprint 12.3 (D13): a server edit starts a new host process, and the memory session store lived in
  // the old one. In development each session is also kept in a file (named by a hash of the id, never
  // the id), so it survives. Not in <outDir>/.luxel: every build removes that directory.
  // One directory per project (node_modules may be shared by several: a workspace, a link).
  env['LUXEL_DEV_SESSION_FILE'] = join(root, 'node_modules', '.cache', 'luxel', `dev-sessions-${createHash('sha256').update(root).digest('hex').slice(0, 12)}`);

  const cache = createBuildCache();
  let child: ChildProcess | null = null;
  let hostPort = 0;
  let configPath = '';
  let inputs: string[] = [];
  let broken: { diagnostics: Diagnostic[]; text: string } | null = null;
  const clients = new Set<ServerResponse>();
  let waiters: ((ok: boolean) => void)[] = [];
  const broadcast = () => {
    for (const client of clients) client.write('data: reload\n\n');
  };

  /* ── the host process ──────────────────────────────────────────── */
  const awaitReady = (proc: ChildProcess) =>
    new Promise<number>((done, fail) => {
      const onMessage = (message: { type?: string; port?: number; message?: string }) => {
        if (message.type === 'ready' && typeof message.port === 'number') {
          proc.off('message', onMessage);
          done(message.port);
        } else if (message.type === 'error') {
          proc.off('message', onMessage);
          fail(new HostReported(typeof message.message === 'string' ? message.message : 'the host did not start'));
        }
      };
      proc.on('message', onMessage);
      proc.once('exit', () => fail(new HostReported('the host process ended')));
    });
  // A spare host process, forked ahead with its modules loaded (no app yet): a server change hands
  // it the build instead of waiting for a new process to start.
  let spare: ChildProcess | null = null;
  // Sprint 11: set by close(); a spare scheduled just before it must not fork afterwards (its
  // directory may be gone: the fork then failed with ENOENT after close, found on the benchmark machine).
  let closed = false;
  let spareTimer: NodeJS.Timeout | null = null;
  const forkSpare = () => {
    spareTimer = null;
    if (closed || (spare && spare.exitCode === null && spare.connected)) return;
    spare = fork(HOST_ENTRY, ['--spare'], { cwd: root, env, stdio: ['ignore', 'inherit', 'inherit', 'ipc'] });
  };
  const stopChild = async () => {
    const proc = child;
    child = null;
    if (!proc || proc.exitCode !== null) return;
    const ended = new Promise((done) => proc.once('exit', done));
    proc.kill('SIGKILL');
    await ended;
  };
  const restartHost = async (fresh: boolean): Promise<'reloaded' | 'restarted'> => {
    if (!fresh && child && child.connected) {
      const ready = awaitReady(child);
      child.send('reload');
      hostPort = await ready;
      return 'reloaded';
    }
    const ready = spare && spare.exitCode === null && spare.connected ? spare : null;
    spare = null;
    const proc = ready ?? fork(HOST_ENTRY, [configPath], { cwd: root, env, stdio: ['ignore', 'inherit', 'inherit', 'ipc'] });
    const started = awaitReady(proc);
    if (ready) proc.send({ type: 'start', config: configPath });
    try {
      hostPort = await started;
    } catch (error) {
      // The new process did not start the build. It is ended, and the host that was running stays the
      // host: `child` and `hostPort` never name a process that loaded nothing.
      if (proc.exitCode === null) proc.kill('SIGKILL');
      if (!closed) spareTimer = setTimeout(forkSpare, 50).unref();
      throw error;
    }
    const previous = child;
    child = proc;
    // The old host stops after the new one serves; the next spare is forked in the background.
    if (previous && previous.exitCode === null) previous.kill('SIGKILL');
    if (!closed) spareTimer = setTimeout(forkSpare, 50).unref();
    return 'restarted';
  };

  /* ── build ─────────────────────────────────────────────────────── */
  // What the RUNNING host process loaded, which is what decides whether a build needs a new process
  // (Node caches modules by URL). Both are about the process, not about the previous build: a build
  // that failed, or a host that did not start, changes neither.
  //   loadedBundle  the digest of the server bundle (.luxel/events.mjs) the process imported;
  //   staleServer   a file under server/ or luxel.config.ts was saved since the process started
  //                 (the bindings and their imports are loaded from those files, outside the bundle).
  // They are set only when a new process has started a build, so a server change waits through any
  // number of failed builds and failed starts until a process has loaded it.
  let loadedBundle: string | undefined;
  let staleServer = false;
  const rebuild = async (changed: ReadonlySet<string>): Promise<boolean> => {
    const started = performance.now();
    if ([...changed].some((f) => f.startsWith('server/') || f === 'luxel.config.ts')) staleServer = true;
    const result = await buildProject({ root, cache });
    if (result.diagnostics.length) log(`luxel dev: ${diagnosticSummary(result.diagnostics)}`);
    if (!result.ok) {
      broken = { diagnostics: result.diagnostics, text: diagnosticSummary(result.diagnostics) };
      log('luxel dev: build failed; the page shows the errors until the next good build');
      broadcast();
      return false;
    }
    writeBuild(result);
    inputs = result.inputs;
    configPath = join(result.outDir, 'luxel.config.json');
    const bundle = cache.last?.serverBundle;
    let how: string;
    try {
      how = await restartHost(!child || staleServer || bundle !== loadedBundle);
      if (how === 'restarted') {
        loadedBundle = bundle;
        staleServer = false;
      }
    } catch (error) {
      // Cover fix NB3: the host's own coded report, or a reference: never another exception's text.
      broken = { diagnostics: [], text: `luxel-host could not start the build:\n${error instanceof HostReported ? error.message : `the host process failed (e-${randomBytes(8).toString('hex')})`}` };
      log(`luxel dev: ${broken.text}`);
      broadcast();
      return false;
    }
    broken = null;
    const last = cache.last;
    log(`luxel dev: built in ${Math.round(performance.now() - started)} ms (${last?.compiled ?? 0} view(s) compiled, ${last?.reused ?? 0} reused; handlers ${last?.events ?? 'none'}; host ${how})`);
    broadcast();
    return true;
  };

  /* ── watch ─────────────────────────────────────────────────────── */
  let timer: NodeJS.Timeout | null = null;
  let running: Promise<unknown> = Promise.resolve();
  const pending = new Set<string>();
  /** Content hash of each watched file at its last build: a second watch event with the same bytes is no change. */
  const lastSeen = new Map<string, string>();
  const digest = (file: string) => {
    try {
      return createHash('sha256').update(readFileSync(resolve(root, file))).digest('hex');
    } catch {
      return 'missing';
    }
  };
  const schedule = (file: string) => {
    // Editors write a file in several steps and the watcher reports each: rebuild only on new bytes.
    const hash = digest(file);
    if (lastSeen.get(file) === hash) return;
    lastSeen.set(file, hash);
    pending.add(file);
    if (timer) clearTimeout(timer);
    // A short debounce: editors write a file in several steps.
    timer = setTimeout(() => {
      const changed = new Set(pending);
      pending.clear();
      running = running.then(async () => {
        const ok = await rebuild(changed);
        const done = waiters;
        waiters = [];
        for (const w of done) w(ok);
      });
    }, 25);
  };
  const isOutput = (file: string) => OWNED.some((o) => file === o || file.startsWith(`${o}/`));
  const watchers: FSWatcher[] = [];
  const watchInputs = () => {
    for (const w of watchers.splice(0)) w.close();
    watchers.push(
      watch(root, { recursive: true }, (_event, name) => {
        const file = String(name ?? '').split(sep).join('/');
        if (!file || isOutput(file) || file.includes('node_modules')) return;
        if (file === 'luxel.config.ts' || file.startsWith('src/') || file.startsWith('server/') || file.startsWith('i18n/')) schedule(file);
      }),
    );
    // Inputs outside the project (shared stylesheets): watch each file's directory.
    for (const dir of new Set(inputs.filter((f) => f.startsWith('..')).map((f) => dirname(resolve(root, f))))) {
      if (existsSync(dir)) {
        watchers.push(
          watch(dir, (_event, name) => {
            const file = relative(root, join(dir, String(name))).split(sep).join('/');
            if (name && inputs.includes(file)) schedule(file);
          }),
        );
      }
    }
  };

  /* ── proxy ─────────────────────────────────────────────────────── */
  const proxy = createServer((req: IncomingMessage, res: ServerResponse) => {
    // Sprint 11 (red team RT-9): only this machine's names for this server (DNS rebinding: a page of
    // another site that points its own name at 127.0.0.1 must not read the dev pages).
    const hostHeader = String(req.headers.host ?? '');
    const port = (proxy.address() as { port: number } | null)?.port;
    const names = new Set([`localhost:${port}`, `127.0.0.1:${port}`, `[::1]:${port}`, ...(options.host ? [`${options.host}:${port}`] : [])]);
    if (!names.has(hostHeader.toLowerCase())) {
      res.writeHead(421, { 'Content-Type': 'text/plain', 'Cache-Control': 'no-store' }).end('luxel dev: unknown host');
      return;
    }
    const path = (req.url ?? '/').split('?')[0] ?? '/';
    if (path === '/_luxel/dev/reload.js') {
      res.writeHead(200, { 'Content-Type': 'text/javascript; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' }).end(DEV_SCRIPT);
      return;
    }
    if (path === '/_luxel/dev/events') {
      res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store', Connection: 'keep-alive' });
      res.write(': luxel dev\n\n');
      clients.add(res);
      req.on('close', () => clients.delete(res));
      return;
    }
    const page = !path.startsWith('/_luxel/');
    if (broken && page && (req.method === 'GET' || req.method === 'HEAD')) {
      const body = errorPage(broken.diagnostics, broken.text);
      res.writeHead(500, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', 'Content-Security-Policy': ERROR_CSP, 'X-Content-Type-Options': 'nosniff', 'Content-Length': String(Buffer.byteLength(body)) });
      res.end(req.method === 'HEAD' ? undefined : body);
      return;
    }
    if (!hostPort) {
      res.writeHead(503, { 'Content-Type': 'text/plain' }).end('luxel dev: no build yet');
      return;
    }
    const upstream = request(
      { host: '127.0.0.1', port: hostPort, method: req.method, path: req.url, headers: { ...req.headers, ...(page ? { 'accept-encoding': 'identity' } : {}) } },
      (answer) => {
        const type = String(answer.headers['content-type'] ?? '');
        if (!page || !type.startsWith('text/html')) {
          res.writeHead(answer.statusCode ?? 502, answer.headers);
          answer.pipe(res);
          return;
        }
        const chunks: Buffer[] = [];
        answer.on('data', (c: Buffer) => chunks.push(c));
        answer.on('end', () => {
          const html = Buffer.concat(chunks)
            .toString('utf8')
            .replace('</body>', `<script src="/_luxel/dev/reload.js" integrity="${DEV_HASH}"></script></body>`);
          const headers = { ...answer.headers };
          delete headers['content-length'];
          // Sprint 8: the host streams filled pages (chunked); the dev server sends the whole page.
          delete headers['transfer-encoding'];
          delete headers['etag'];
          const csp = headers['content-security-policy'];
          if (typeof csp === 'string') headers['content-security-policy'] = csp.replace(/script-src ([^;]*)/, `script-src $1 '${DEV_HASH}'`);
          headers['cache-control'] = 'no-store';
          res.writeHead(answer.statusCode ?? 200, { ...headers, 'content-length': String(Buffer.byteLength(html)) });
          res.end(html);
        });
      },
    );
    upstream.on('error', () => {
      if (!res.headersSent) res.writeHead(502, { 'Content-Type': 'text/plain' });
      res.end('luxel dev: host unavailable');
    });
    req.pipe(upstream);
  });

  const first = await rebuild(new Set());
  watchInputs();
  // Sprint 11: loopback by default. A development server generates its key, injects a script and
  // shows source code in its error page: it is never reachable from the network unless asked
  // (`luxel dev --host <address>`, e.g. to try the app on a phone on a trusted network).
  await new Promise<void>((done) => proxy.listen(options.port, options.host ?? '127.0.0.1', done));
  const address = proxy.address();
  const port = typeof address === 'object' && address ? address.port : options.port;
  log(`luxel dev: ${first ? 'serving' : 'waiting for a valid build'} on http://${options.host && options.host !== '127.0.0.1' ? options.host : 'localhost'}:${port}${options.host && options.host !== '127.0.0.1' ? ' (reachable from the network: development only)' : ''}`);

  return {
    port,
    nextBuild: () => new Promise((done) => waiters.push(done)),
    async close() {
      closed = true;
      if (spareTimer) clearTimeout(spareTimer);
      for (const w of watchers) w.close();
      for (const c of clients) c.end();
      if (timer) clearTimeout(timer);
      await running;
      await stopChild();
      if (spare && spare.exitCode === null) spare.kill('SIGKILL');
      proxy.closeAllConnections();
      await new Promise<void>((done) => proxy.close(() => done()));
    },
  };
}
