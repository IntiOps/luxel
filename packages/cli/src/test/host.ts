// `luxel test` (Sprint 12.3, ADR-061 §5): the host a screen test talks to. It is luxel-host's own
// startHost (the production code path) for the built app, listening on loopback on a port the system
// picks, with a view key made for this process. One host per test process: Node loads the app's
// modules once per process, so its in-memory stores and data live as long as the test file runs.
//
// Nothing of the host is changed or replaced: the same routes, checks, tokens and rate limits. The
// harness only adds what a test process has to bring itself: a key and an address.
import { randomBytes } from 'node:crypto';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { type HostConfig, readHostConfig, type SessionPrincipal, type SessionStore, startHost, storeSessions } from '@luxel-framework/gateway';
import { buildProblem, findBuild, refuseProduction, ROOT_VARIABLE, ScreenTestError } from './app.js';

export interface TestHost {
  /** `http://127.0.0.1:<port>` */
  origin: string;
  config: HostConfig;
  /** The app's session store, from the bindings module the host loaded (the same module instance). */
  sessionStore: SessionStore | undefined;
  close: () => Promise<void>;
}

let running: Promise<TestHost> | undefined;

async function start(): Promise<TestHost> {
  refuseProduction();
  const given = process.env[ROOT_VARIABLE];
  const root = resolve(given ?? process.cwd());
  // `luxel test` compared the build with the sources before it started this process; a test file run
  // directly with `node --test` is checked here.
  const problem = given ? null : buildProblem(root);
  if (problem) throw new ScreenTestError(`luxel test: ${problem}`);
  const build = findBuild(root);
  if (!build) throw new ScreenTestError(`luxel test: no build found in ${root} (run \`luxel build\` first: luxel test does not compile)`);
  // What luxel-host reads from the environment. The key is always this process's own (a key in the
  // developer's shell is never used by a test); the rest keeps what is set.
  process.env['LUXEL_VIEW_KEYS'] = `test:${randomBytes(32).toString('base64')}`;
  process.env['LUXEL_ENV'] ??= 'test';
  process.env['LUXEL_GATEWAY_LOG'] ??= '0';
  const { config, dir } = readHostConfig(build.configPath);
  const host = await startHost(build.configPath, 0, '127.0.0.1');
  // The module the host imported (Node keeps one instance per URL), so a session opened through its
  // store is a session of the running app.
  const bindings = (await import(pathToFileURL(resolve(dir, config.bindings)).href)) as { sessionStore?: SessionStore };
  return { origin: `http://127.0.0.1:${host.port}`, config, sessionStore: bindings.sessionStore, close: host.close };
}

/** The process's host, started on first use. */
export function testHost(): Promise<TestHost> {
  running ??= start();
  return running;
}

/** Stops the host (after the last test of the file). */
export async function closeHost(): Promise<void> {
  const current = running;
  running = undefined;
  if (current) await current.then((host) => host.close(), () => undefined);
}

/**
 * `open(screen, { as })`: a session for this principal, asked of the app's own session store, exactly
 * as the framework does when a handler signs someone in (a new session id and CSRF token). Returns
 * the session cookie as a browser would keep it (`name=value`). It skips the sign-in screen, not one
 * check after it: the page load and every event go through the host with this cookie.
 */
export async function openSession(host: TestHost, principal: SessionPrincipal): Promise<string> {
  refuseProduction();
  if (!host.sessionStore) throw new ScreenTestError('open(…, { as }): the app\'s bindings export no sessionStore, so the harness cannot open a session; sign in through the app\'s sign-in screen instead');
  const { setCookie } = await storeSessions(host.sessionStore).login(null, principal);
  return setCookie.split(';')[0] as string;
}
