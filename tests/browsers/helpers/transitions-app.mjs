import { execFile, spawn } from 'node:child_process';
import { once } from 'node:events';
import { cpSync, mkdirSync, readFileSync, readdirSync, symlinkSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { promisify } from 'node:util';
import { bundleRuntime } from '../../../packages/runtime/build.mjs';

const repo = join(import.meta.dirname, '../../..');
const fixture = join(repo, 'tests/fixtures/transitions-app');
const run = promisify(execFile);

export async function prepareTransitionsApps(scratch) {
  const localScope = join(scratch, 'node_modules/@luxel-framework');
  const workspaceScope = join(repo, 'node_modules/@luxel-framework');
  const runtime = join(localScope, 'runtime');
  mkdirSync(runtime, { recursive: true });
  for (const name of readdirSync(workspaceScope)) {
    if (name !== 'runtime') symlinkSync(join(workspaceScope, name), join(localScope, name), 'dir');
  }
  cpSync(join(repo, 'packages/runtime/package.json'), join(runtime, 'package.json'));
  const { manifest } = await bundleRuntime({ outDir: join(runtime, 'dist') });

  const build = async (enabled) => {
    const root = join(scratch, enabled ? 'enabled' : 'disabled');
    cpSync(fixture, root, { recursive: true });
    if (enabled) {
      const config = join(root, 'luxel.config.ts');
      writeFileSync(config, readFileSync(config, 'utf8').replace('defineConfig({', 'defineConfig({ transitions: true,'));
    }
    await run(process.execPath, [join(repo, 'packages/cli/dist/src/cli.js'), 'build', '--root', root], { cwd: root });
    return join(root, 'dist/luxel.config.json');
  };

  const enabled = await build(true);
  const disabled = await build(false);
  return { enabled, disabled, modules: manifest.modules };
}

export async function serveTransitionsApp(config, port) {
  const child = spawn(process.execPath, [join(repo, 'packages/gateway/dist/src/cli.js'), config], {
    cwd: dirname(config),
    env: { ...process.env, PORT: String(port), LUXEL_VIEW_KEYS: `vt:${Buffer.alloc(32, 3).toString('base64')}`, LUXEL_GATEWAY_LOG: '0' },
    stdio: ['ignore', 'ignore', 'inherit'],
  });
  const closed = new Promise((resolve) => child.once('close', resolve));
  const stop = async () => {
    child.kill();
    await closed;
  };
  const origin = `http://127.0.0.1:${port}`;
  try {
    await once(child, 'spawn');
    for (let i = 0; i < 150 && child.exitCode === null && child.signalCode === null; i += 1) {
      const healthy = await fetch(`${origin}/healthz`, { signal: AbortSignal.timeout(1000) }).then((response) => response.ok, () => false);
      if (healthy) return { origin, stop };
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    throw new Error(`luxel-host did not start on port ${port}`);
  } catch (error) {
    await stop();
    throw error;
  }
}
