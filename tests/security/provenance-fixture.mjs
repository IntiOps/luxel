import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { chmodSync, closeSync, cpSync, existsSync, lstatSync, mkdirSync, mkdtempSync, openSync, readFileSync, readdirSync, realpathSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join, resolve, sep } from 'node:path';
import { performance } from 'node:perf_hooks';
import { bundleRuntime } from '../../packages/runtime/build.mjs';
import { ROOT } from '../helpers/template-app.mjs';

export const SERVICE = { uid: 65534, gid: 65534 };
export const CLI_PATH = 'node_modules/@luxel-framework/cli/dist/src/cli.js';
export const HOST_PATH = 'node_modules/@luxel-framework/gateway/dist/src/cli.js';
export const SIGUSR1 = process.allowedNodeEnvironmentFlags.has('--disable-sigusr1') ? ['--disable-sigusr1'] : [];
export const cleanEnv = { PATH: process.env.PATH, HOME: '/nonexistent' };
export const viewEnv = { ...cleanEnv, PORT: '0', LUXEL_HOSTS: 'localhost', LUXEL_VIEW_KEYS: `test:${Buffer.alloc(32, 12).toString('base64')}` };

let sequence = 0;
export function serviceFixture(t) {
  if (process.getuid?.() !== 0) throw new Error('needs root to run the non-root provenance harness');
  const dir = `/var/lib/luxel-test-${process.pid}-${++sequence}`;
  mkdirSync(dir, { mode: 0o755 });
  chmodSync(dir, 0o755);
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function installedPackage(name, searchPaths) {
  for (const directory of searchPaths) {
    const path = join(directory, name);
    if (existsSync(join(path, 'package.json'))) return realpathSync(path);
  }
}

/** Copy the available production closure, preserving each requester's installed resolution. */
export function copyDependencies(dir, names, from = [join(ROOT, 'node_modules')]) {
  const modules = resolve(dir, 'node_modules');
  const placements = new Map();
  // Reserve the app's own imports before considering any transitive dependency for hoisting.
  for (const name of names) {
    const source = installedPackage(name, from);
    assert.ok(source, `missing installed package ${name}`);
    placements.set(join(modules, name), source);
  }
  for (const [target, source] of placements) {
    const workspace = dirname(source) === join(ROOT, 'packages');
    mkdirSync(dirname(target), { recursive: true });
    if (workspace) {
      mkdirSync(target, { recursive: true });
      cpSync(join(source, 'package.json'), join(target, 'package.json'));
      cpSync(join(source, 'dist/src'), join(target, 'dist/src'), { recursive: true, dereference: true });
    } else {
      cpSync(source, target, {
        recursive: true, dereference: true, filter: (path) => path !== join(source, 'node_modules'),
      });
    }
    const pkg = JSON.parse(readFileSync(join(source, 'package.json'), 'utf8'));
    const sourceRequire = createRequire(join(source, 'package.json'));
    const targetRequire = createRequire(join(target, 'package.json'));
    const dependencies = { ...pkg.peerDependencies, ...pkg.dependencies, ...pkg.optionalDependencies };
    for (const dependency of Object.keys(dependencies)) {
      // Use the real package path so a symlinked workspace install resolves from its original location.
      // Searching directories also handles packages that export only subpaths or only ESM.
      const installed = installedPackage(dependency, sourceRequire.resolve.paths(dependency));
      if (!installed && (pkg.optionalDependencies?.[dependency] || pkg.peerDependenciesMeta?.[dependency]?.optional)) continue;
      assert.ok(installed, `${pkg.name} cannot resolve installed package ${dependency}`);

      const candidates = targetRequire.resolve.paths(dependency)
        .map((path) => join(path, dependency)).filter((path) => path.startsWith(modules + sep));
      const visible = candidates.find((path) => placements.has(path));
      if (!visible) placements.set(join(modules, dependency), installed);
      else if (placements.get(visible) !== installed) placements.set(join(target, 'node_modules', dependency), installed);
    }
  }
}

export async function installFixture(dir, names, sources) {
  copyDependencies(dir, names, sources);
  const runtime = join(dir, 'node_modules/@luxel-framework/runtime/dist');
  if (existsSync(runtime)) await bundleRuntime({ outDir: runtime });
}

export function protect(path) {
  const stat = lstatSync(path);
  if (stat.isSymbolicLink()) return;
  if (stat.isDirectory()) {
    for (const name of readdirSync(path)) protect(join(path, name));
  }
  // Preserve owner permissions and executability, grant the service account read/traverse.
  chmodSync(path, (stat.mode & 0o700) | (stat.isDirectory() || stat.mode & 0o100 ? 0o055 : 0o044));
}

export function command(args, cwd, env = {}) {
  const logs = mkdtempSync(join(tmpdir(), 'luxel-test-logs-'));
  const stdout = openSync(join(logs, 'stdout'), 'w');
  const stderr = openSync(join(logs, 'stderr'), 'w');
  try {
    const run = spawnSync(process.execPath, args, { cwd, env: { ...cleanEnv, ...env }, stdio: ['ignore', stdout, stderr], timeout: 30_000 });
    assert.ifError(run.error);
    return { ...run, stdout: readFileSync(join(logs, 'stdout'), 'utf8'), stderr: readFileSync(join(logs, 'stderr'), 'utf8') };
  } finally {
    closeSync(stdout);
    closeSync(stderr);
    rmSync(logs, { recursive: true, force: true });
  }
}

export function success(result) {
  assert.equal(result.status, 0, result.stderr);
  return result.stdout;
}

export function signFixture(tools, app, env = {}) {
  const cli = join(tools, CLI_PATH);
  const pair = success(command([cli, 'keygen'], app));
  const signing = /LUXEL_SIGNING_KEY=(\S+)/.exec(pair)[1];
  const publicKey = /LUXEL_PROVENANCE_KEYS=(\S+)/.exec(pair)[1];
  success(command([cli, 'sign', '--prepare'], app, env));
  success(command([cli, 'sign'], app, { ...env, LUXEL_SIGNING_KEY: signing }));
  return publicKey;
}

/** Build with a copy of the tools, then prepare and sign with just the production install in the app. */
export async function assembleFixture(tools, dir, dependencies, { sources, env } = {}) {
  await installFixture(tools, ['@luxel-framework/cli']);
  const cli = join(tools, CLI_PATH);
  const modules = join(dir, 'node_modules');
  cpSync(join(tools, 'node_modules'), modules, { recursive: true });
  success(command([cli, 'build'], dir, env));

  rmSync(modules, { recursive: true });
  copyDependencies(dir, dependencies, sources);
  const runtime = 'node_modules/@luxel-framework/runtime/dist';
  cpSync(join(tools, runtime), join(dir, runtime), { recursive: true });

  const publicKey = signFixture(tools, dir, env);
  success(command([cli, 'verify'], dir, { ...env, LUXEL_PROVENANCE_KEYS: publicKey }));
  protect(dir);
  return publicKey;
}

/** Pass the caller's environment through so a missing setting reaches the host as missing. */
export function spawnService(args, cwd, env = cleanEnv, stdio = ['ignore', 'pipe', 'pipe'], node = process.execPath) {
  return spawn(node, args, { ...SERVICE, cwd, env, stdio });
}

/** Stop cleanly on the server's announcement and measure through that announcement. */
export function launchService({ dir, env, node, onServing, args = [...SIGUSR1, HOST_PATH, 'luxel.config.json'] }) {
  return new Promise((resolve, reject) => {
    const time = performance.now();
    const child = spawnService(args, dir, env, undefined, node);
    let stdout = '';
    let stderr = '';
    let elapsed;
    const timeout = setTimeout(() => {
      child.kill('SIGKILL');
      reject(new Error(`host timed out\n${stdout}${stderr}`));
    }, 15_000);
    child.stdout.on('data', (data) => {
      stdout += data;
      if (elapsed === undefined && /luxel-host: serving/.test(stdout)) {
        elapsed = performance.now() - time;
        if (onServing) {
          Promise.resolve().then(() => onServing(stdout)).then(
            () => child.kill('SIGTERM'),
            (error) => { reject(error); child.kill('SIGKILL'); },
          );
        } else {
          child.kill('SIGTERM');
        }
      }
    });
    child.stderr.on('data', (data) => { stderr += data; });
    child.on('error', reject);
    child.on('close', (status) => {
      clearTimeout(timeout);
      resolve({ stdout, stderr, status, elapsed });
    });
  });
}

export async function startupMedians(dir, production, development) {
  const medians = {};
  for (const [mode, env] of Object.entries({ production, development })) {
    const runs = [];
    for (let i = 0; i < 5; i += 1) {
      const result = await launchService({ dir, env });
      assert.match(result.stdout, /luxel-host: serving/, result.stderr);
      runs.push(result.elapsed);
    }
    medians[mode] = runs.sort((a, b) => a - b)[2];
  }
  return medians;
}
