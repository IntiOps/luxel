// luxel-host <config.json> [--check]
//   --check  validate the config, manifests, assets and runtime, then exit (no server).
// Env: PORT (default 8080), LUXEL_VIEW_KEYS (required to serve), LUXEL_VIEW_TOKEN_TTL_MS,
//      LUXEL_GATEWAY_LOG=0 to silence request logs, LUXEL_CSS=inline|link|auto (per-view CSS of
//      filled pages, informative measurements); plus whatever the bindings need
//      (DATABASE_URL, LUXEL_PG_SCHEMA…).
// Sprint 9: LUXEL_ENV=production refuses to start without LUXEL_VIEW_KEYS, with LUXEL_NODES > 1 and
//      a session store or rate limiter that is not shared, or with an invalid configuration
//      (docs/production.md). SIGTERM / SIGINT: graceful stop (LUXEL_SHUTDOWN_GRACE_MS, default 10 s).
import { RUNTIME_MODULES } from '@luxel-framework/check';
import { exitWithStartFailure, type ProvenanceLevel } from './cli.js';
import { attempt, buildApp, readStartConfig, renderBootPage, startFailure, startHost } from './host.js';

// Allowlist logging: a failure is printed as startFailure gives it, never as an exception's message or stack.
const refuse = (error: unknown): never => exitWithStartFailure(startFailure(error));
export async function launch(configPath: string, flag: string | undefined, level: ProvenanceLevel): Promise<void> {
  if (flag === '--check') {
    try {
      // B1: every failure coded as a start codes it (start-codes.ts); the ok line names only the framework's modules.
      const { config, dir } = readStartConfig(configPath);
      const app = attempt(() => buildApp(config, dir), 'LUXEL-S022');
      for (const viewId of Object.keys(config.views)) for (const variant of Object.keys(config.variants)) attempt(() => renderBootPage(app, config, viewId, variant), 'LUXEL-S022');
      const modules = [...app.modules.keys()];
      const other = modules.filter((name) => !RUNTIME_MODULES.includes(name)).length;
      console.log(`luxel-host: ok — ${app.manifests.size} manifests, ${app.assetUrls.size} assets, ${Object.keys(config.variants).length} variants, runtime modules ${modules.filter((name) => RUNTIME_MODULES.includes(name)).join(', ')}${other ? ` and ${other} other` : ''} — provenance: ${level}`);
    } catch (error) {
      refuse(error);
    }
  } else {
    const port = Number(process.env['PORT'] ?? 8080);
    try {
      const host = await startHost(configPath, port);
      let stopping = false;
      const stop = (signal: string) => {
        if (stopping) return;
        stopping = true;
        console.log(`luxel-host: ${signal}, finishing requests in flight`);
        void host.shutdown().then(() => process.exit(0));
      };
      // The handlers are installed before the readiness line: a supervisor may send SIGTERM as soon as it reads it,
      // and without a handler the default action ends the process at once, with no drain (exit by signal).
      process.on('SIGTERM', () => stop('SIGTERM'));
      process.on('SIGINT', () => stop('SIGINT'));
      console.log(`luxel-host: serving on :${port} — provenance: ${level}`);
    } catch (error) {
      refuse(error);
    }
  }
}
