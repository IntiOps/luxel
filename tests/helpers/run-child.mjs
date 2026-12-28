// Children of a test that do NOT block the test's process (0.6.0; the mechanism was proven in
// tests/security/load-parts-host.test.mjs, 0.5.0).
//
// Node's fetch keeps its connection to a host between requests, and the host closes an idle connection after
// five seconds (Node's keep-alive timeout; the host sets none). A process that waits in spawnSync sees none of it:
// when the children of a test took those five seconds (a loaded machine), the test's next request left on the
// connection the host had closed and failed with "fetch failed: other side closed" (ECONNRESET on macOS). With
// its event loop running, the test's process closes the idle connection itself, first.
//
// So a test that asks a host that is still running AFTER it ran a child awaits the child with these helpers.
// They are the awaited forms of tests/helpers/screen-app.mjs and template-app.mjs: the same names, arguments,
// environment and failure messages, and what `run` resolves has the fields of spawnSync's result the tests read
// (status, stdout, stderr). The synchronous helpers stay for the files where every child ends before the first
// connection exists; scripts/lint-rules.mjs keeps the list of those files (scripts/sync-child-exceptions.txt).
import { spawn } from 'node:child_process';
import { CLI, screenApp as copyOfScreenApp } from './screen-app.mjs';
import { CLASSIC, classicApp as copyOfClassicApp, TEMPLATE, templateApp as copyOfTemplateApp } from './template-app.mjs';

/**
 * Runs `node <args>` to its end without blocking this process. Resolves what spawnSync returns of it: `status`
 * (null when the child was killed, also by `timeout`: SIGKILL), `stdout` and `stderr` as text.
 * `env` undefined: this process's environment, as spawnSync does.
 */
export function run(args, { cwd, env, timeout } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, args, { cwd, env, stdio: ['ignore', 'pipe', 'pipe'] });
    const output = { stdout: '', stderr: '' };
    for (const name of ['stdout', 'stderr']) {
      child[name].setEncoding('utf8').on('data', (text) => {
        output[name] += text;
      });
    }
    const timer = timeout ? setTimeout(() => child.kill('SIGKILL'), timeout) : undefined;
    child.once('error', reject);
    child.once('close', (status) => {
      clearTimeout(timer);
      resolve({ status, ...output });
    });
  });
}

/** The luxel CLI in `cwd`, awaited (screen-app.mjs's `luxel`: LUXEL_ENV of the caller's shell is not passed on unless `env` sets it). */
export function luxel(args, cwd, env = {}) {
  const { LUXEL_ENV: _unset, ...rest } = process.env;
  return run([CLI, ...args], { cwd, env: { ...rest, ...env } });
}

/** screen-app.mjs's `screenApp`, its build awaited. */
export async function screenApp({ build = true } = {}) {
  const app = copyOfScreenApp({ build: false });
  if (build) {
    const result = await luxel(['build'], app.dir);
    if (result.status !== 0) {
      app.remove();
      throw new Error(`luxel build failed in the fixture app:\n${result.stderr}`);
    }
  }
  return app;
}

async function built(app, source, build) {
  if (build) {
    const result = await run([CLI, 'build'], { cwd: app.dir });
    if (result.status !== 0) {
      app.remove();
      throw new Error(`luxel build failed in ${source}:\n${result.stderr}`);
    }
  }
  return app;
}

/** template-app.mjs's `templateApp`, its build awaited. */
export function templateApp({ build = true } = {}) {
  return built(copyOfTemplateApp({ build: false }), TEMPLATE, build);
}

/** template-app.mjs's `classicApp`, its build awaited. */
export function classicApp({ build = true } = {}) {
  return built(copyOfClassicApp({ build: false }), CLASSIC, build);
}
