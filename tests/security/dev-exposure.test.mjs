// Sprint 11 (red team scope: "luxel dev expuesto"): a development server generates its own key,
// injects a reload script and shows source code in its error page. It listens on loopback only,
// unless `--host` is given; and it never starts with LUXEL_ENV=production (SEC-S10).
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { networkInterfaces } from 'node:os';
import { test } from 'node:test';
import { CLI, templateApp } from '../helpers/template-app.mjs';

const lanAddress = () => Object.values(networkInterfaces()).flat().find((i) => i && i.family === 'IPv4' && !i.internal)?.address;

test('luxel dev listens on loopback only: the network cannot reach it', async (t) => {
  const app = templateApp({ build: false });
  const child = spawn(process.execPath, [CLI, 'dev', '--port', '0'], { cwd: app.dir, env: { ...process.env, LUXEL_GATEWAY_LOG: '0' }, stdio: ['ignore', 'pipe', 'pipe'] });
  try {
    let out = '';
    const port = await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`no port: ${out}`)), 30_000);
      child.stdout.on('data', (d) => {
        out += d;
        const m = /on http:\/\/localhost:(\d+)/.exec(out);
        if (m) {
          clearTimeout(timer);
          resolve(Number(m[1]));
        }
      });
    });
    const local = await fetch(`http://127.0.0.1:${port}/dom/login`);
    assert.equal(local.status, 200, 'reachable on loopback');
    const lan = lanAddress();
    if (!lan) return t.skip('no non-loopback IPv4 interface on this machine');
    await assert.rejects(fetch(`http://${lan}:${port}/dom/login`, { signal: AbortSignal.timeout(3_000) }), 'not reachable on the network address');
  } finally {
    child.kill();
    app.remove();
  }
});
