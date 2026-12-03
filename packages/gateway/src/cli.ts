#!/usr/bin/env node
// luxel-host <config.json> [--check]
//   --check  validate the config, manifests, assets and runtime, then exit (no server).
// Env: PORT (default 8080), LUXEL_VIEW_KEYS (required to serve), LUXEL_VIEW_TOKEN_TTL_MS,
//      LUXEL_GATEWAY_LOG=0 to silence request logs, LUXEL_CSS=inline|link|auto (per-view CSS of
//      filled pages, informative measurements); plus whatever the bindings need
//      (DATABASE_URL, LUXEL_PG_SCHEMA…).
// Sprint 9: LUXEL_ENV=production refuses to start without LUXEL_VIEW_KEYS, with LUXEL_NODES > 1 and
//      a session store or rate limiter that is not shared, or with an invalid configuration
//      (docs/production.md). SIGTERM / SIGINT: graceful stop (LUXEL_SHUTDOWN_GRACE_MS, default 10 s).
import { buildApp, HostStartError, readHostConfig, renderBootPage, startHost } from './host.js';

const [configPath, flag] = process.argv.slice(2);
if (!configPath) {
  console.error('usage: luxel-host <config.json> [--check]');
  process.exit(2);
}

if (flag === '--check') {
  const { config, dir } = readHostConfig(configPath);
  const app = buildApp(config, dir);
  for (const viewId of Object.keys(config.views)) for (const variant of Object.keys(config.variants)) renderBootPage(app, config, viewId, variant);
  console.log(
    `luxel-host: ok — ${app.manifests.size} manifests, ${app.assetUrls.size} assets, ${Object.keys(config.variants).length} variants, runtime modules ${[...app.modules.keys()].join(', ')}`,
  );
} else {
  const port = Number(process.env['PORT'] ?? 8080);
  try {
    // Sprint 12.3 (D13): the development session file belongs to `luxel dev`, which starts its hosts
    // itself; this command never keeps sessions in a file, whatever LUXEL_ENV says.
    if (process.env['LUXEL_DEV_SESSION_FILE']) throw new HostStartError('LUXEL_DEV_SESSION_FILE is set: that variable belongs to `luxel dev`; luxel-host keeps no session file. Unset it.');
    const host = await startHost(configPath, port);
    console.log(`luxel-host: serving ${configPath} on :${port}`);
    let stopping = false;
    const stop = (signal: string) => {
      if (stopping) return;
      stopping = true;
      console.log(`luxel-host: ${signal}, finishing requests in flight`);
      void host.shutdown().then(() => process.exit(0));
    };
    process.on('SIGTERM', () => stop('SIGTERM'));
    process.on('SIGINT', () => stop('SIGINT'));
  } catch (error) {
    // A clear reason and no value: HostStartError messages never carry a secret. Anything else
    // (a bindings module failing) is reported by its kind only.
    // Sprint 10 (DX): outside production the message is shown, so a setup mistake names itself.
    const detail = process.env['LUXEL_ENV'] !== 'production' && error instanceof Error ? `: ${error.message}` : '';
    const reason = error instanceof HostStartError ? error.message : `the bindings or handlers failed to load (${error instanceof Error ? error.name : 'error'})${detail}`;
    console.error(`luxel-host: not starting: ${reason}`);
    process.exit(1);
  }
}
