// Test host for the Luxel gateway: one node:http process with
//   - the examples' auth API (/api/session, /api/login, /login, /logout): same
//     cookie and same session store as every baseline;
//   - @luxel-framework/gateway on /_luxel/* with 03-luxel's views exactly as luxel-host serves them (the
//     login adapter and the defineEvent handlers, ADR-018) and its validated manifests (the 0.6
//     wire decodes requests against them), over the shared business service (PostgreSQL).
// The matrix attacks it with direct requests: the runtime is not involved.
//
// Env: PORT, DATABASE_URL, LUXEL_PG_SCHEMA, LUXEL_VIEW_KEYS, LUXEL_RUNTIME_HASH,
//      LUXEL_VIEW_TOKEN_TTL_MS (optional), LUXEL_SESSION_TTL_MS (optional).
import { createServer } from 'node:http';
import { join } from 'node:path';
import { buildApp, createGateway, loadViews, parseViewKeys, readHostConfig } from '@luxel-framework/gateway';
import { handleAppRequest } from '../../../examples/shared/server/api.mjs';

// Same views and manifests as examples/03-luxel; the examples' /api login is mounted too, so the
// matrix logs in the same way everywhere.
// Sprint 9 (ADR-039): the baselines' /api login above and the gateway share one session store in
// this process (the lab adapter over session.mjs); luxel-host itself uses the framework's stores.
process.env.LUXEL_SESSION_STORE ??= 'lab';
const { config, dir } = readHostConfig(join(import.meta.dirname, '..', '..', '..', 'examples', '03-luxel', 'luxel.config.json'));
const app = buildApp(config, dir);
const { bindings, views } = await loadViews(config, dir, app);
const gateway = createGateway({
  views,
  manifests: (viewId) => app.manifests.get(viewId)?.manifest,
  resolveSession: bindings.resolveSession,
  startSession: bindings.startSession,
  viewKeys: parseViewKeys(process.env.LUXEL_VIEW_KEYS),
  ...(process.env.LUXEL_VIEW_TOKEN_TTL_MS ? { viewTokenTtlMs: Number(process.env.LUXEL_VIEW_TOKEN_TTL_MS) } : {}),
  logger: process.env.LUXEL_GATEWAY_LOG === '1' ? undefined : () => {},
});

const server = createServer((req, res) => {
  if (gateway.handle(req, res)) return;
  if (handleAppRequest(req, res)) return;
  if ((req.url ?? '').startsWith('/healthz')) {
    res.writeHead(200, { 'Content-Type': 'text/plain' }).end('ok');
    return;
  }
  res.writeHead(404, { 'Content-Type': 'text/plain' }).end('Not Found');
});
server.listen(Number(process.env.PORT ?? 8090));
