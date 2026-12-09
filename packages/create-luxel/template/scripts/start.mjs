import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { constants } from 'node:os';
import { dirname, join } from 'node:path';

const args = ['luxel.config.json'];
if (process.argv[2] === '--check') args.push('--check');

function launchError(error) {
  console.error(`Could not launch luxel-host: ${error.code === 'MODULE_NOT_FOUND' ? 'install dependencies first (npm install)' : error.message.split('\n')[0]}`);
  process.exitCode = 1;
}

try {
  const require = createRequire(import.meta.url);
  // The gateway ships luxel-host's CLI beside its public entry point in dist/src.
  const cli = join(dirname(require.resolve('@luxel-framework/gateway')), 'cli.js');
  const nodeFlags = process.allowedNodeEnvironmentFlags.has('--disable-sigusr1') ? ['--disable-sigusr1'] : [];
  const host = spawn(process.execPath, [...nodeFlags, cli, ...args], {
    env: { ...process.env, LUXEL_ENV: 'production' },
    stdio: 'inherit',
  });

  // On Windows the console already sends Ctrl+C to the host, and kill() would terminate it before its drain.
  for (const signal of process.platform === 'win32' ? ['SIGTERM'] : ['SIGINT', 'SIGTERM']) {
    process.on(signal, () => host.kill(signal));
  }
  if (process.platform === 'win32') process.on('SIGINT', () => {});
  host.once('error', launchError);
  host.once('exit', (code, signal) => {
    process.exitCode = code ?? 128 + constants.signals[signal];
  });
} catch (error) {
  launchError(error);
}
