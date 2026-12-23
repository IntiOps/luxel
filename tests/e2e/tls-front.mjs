// The origin a spec that signs in uses, per engine.
// The session cookie is `__Host-luxel_session`, always Secure. Chromium and Firefox treat http://127.0.0.1 as a
// secure context and store it; WebKit does not (tests/browsers/static-login.spec.mjs asserts it), so over plain
// HTTP a sign-in never lands there. For WebKit the same host is therefore served through a TLS front: Caddy with
// its internal CA (tests/cluster/infra.mjs: CADDY_BIN, `caddy` on the PATH, or the caddy:2-alpine image), and the
// browser context accepts that CA (`ignoreHTTPSErrors`). The other engines keep the direct origin, so what they
// test does not change.
import { request } from 'node:https';
import { startCaddy } from '../cluster/infra.mjs';

async function healthy(origin) {
  for (let i = 0; i < 300; i += 1) {
    const ok = await new Promise((resolve) => {
      const req = request(`${origin}/healthz`, { rejectUnauthorized: false }, (res) => {
        res.resume();
        resolve(res.statusCode === 200);
      });
      req.on('error', () => resolve(false));
      req.end();
    });
    if (ok) return;
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error(`${origin} did not become healthy`);
}

/**
 * `hostPort`: where the host (or its cluster front) listens on plain HTTP. `frontPort`: a free port for the TLS
 * front, used in WebKit only. `protocols`: the HTTP versions the front offers the browser (Caddy's `protocols`;
 * default HTTP/1.1 and HTTP/2). Returns { origin, stop(), contextOptions }: pass contextOptions to newContext().
 */
export async function originFor(browserName, hostPort, frontPort, protocols = 'h1 h2') {
  if (browserName !== 'webkit') return { origin: `http://127.0.0.1:${hostPort}`, stop: () => {}, contextOptions: {} };
  const front = startCaddy({ listen: frontPort, nodePorts: [hostPort], tls: true, protocols });
  const origin = `https://localhost:${frontPort}`;
  try {
    await healthy(origin);
    // The container's network interface is still being set up for a moment after it answers (parts-fronts.spec.mjs).
    await new Promise((r) => setTimeout(r, 2000));
  } catch (error) {
    front.stop();
    throw error;
  }
  return { origin, stop: front.stop, contextOptions: { ignoreHTTPSErrors: true } };
}
