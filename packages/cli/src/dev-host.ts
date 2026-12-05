// The host process of `luxel dev` (Sprint 10). `luxel dev` starts it with an IPC channel; it serves
// the build with luxel-host's own startHost (the production code path) on an internal port.
//
//   "reload"  the build changed but no server module did: start the host again in this process,
//             with the same bindings (their in-memory sessions survive a view or CSS change).
// A change to a server module (bindings, handlers, the contract) ends this process instead: Node
// caches ES modules by URL, so only a new process loads the new code.
import { startFailure, startHost } from '@luxel-framework/gateway';

// `--spare`: forked ahead of time with its modules loaded but no app; it starts when `luxel dev`
// hands it a build ({ type: "start", config }), which saves the start-up of a new process.
let configPath = process.argv[2] === '--spare' ? '' : (process.argv[2] as string);
let host: Awaited<ReturnType<typeof startHost>> | null = null;
const send = (message: Record<string, unknown>) => process.send?.(message);

async function start(): Promise<void> {
  const previous = host;
  host = null;
  await previous?.close();
  try {
    // Sprint 11 (red team: luxel dev exposed): the internal host listens on loopback only.
    host = await startHost(configPath, 0, '127.0.0.1');
    send({ type: 'ready', port: host.port });
  } catch (error) {
    // Allowlist logging: never an exception's message (the terminal and the error page show this text).
    send({ type: 'error', message: startFailure(error) });
  }
}

process.on('message', (message: unknown) => {
  if (message === 'reload') void start();
  else if (typeof message === 'object' && message !== null && (message as { type?: string }).type === 'start') {
    configPath = String((message as { config?: unknown }).config);
    void start();
  }
});
process.on('disconnect', () => process.exit(0));
if (configPath) void start();
