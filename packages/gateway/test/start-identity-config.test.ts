import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { startHost } from '../src/host.js';

test('luxel-host refuses to start when the JWKS minimum refresh interval exceeds the cache lifetime', async (t) => {
  const previousViewKeys = process.env['LUXEL_VIEW_KEYS'];
  process.env['LUXEL_VIEW_KEYS'] = `test:${Buffer.alloc(32, 1).toString('base64')}`;
  t.after(() => {
    if (previousViewKeys === undefined) delete process.env['LUXEL_VIEW_KEYS'];
    else process.env['LUXEL_VIEW_KEYS'] = previousViewKeys;
  });

  const dir = mkdtempSync(join(tmpdir(), 'luxel-host-identity-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const path = join(dir, 'luxel.config.json');
  writeFileSync(path, JSON.stringify({
    bindings: 'bindings.mjs',
    runtime: 'missing-test-runtime',
    assets: {},
    views: { home: { page: 'pages/home.html', manifest: 'manifests/home.json' } },
    variants: { dom: { renderer: 'dom' } },
    home: '/dom/home',
    identity: {
      mode: 'gateway-jwt',
      issuer: 'https://sso.example.test',
      audience: 'account',
      jwksUrl: 'https://sso.example.test/jwks',
      jwksCacheSeconds: 60,
      jwksMinRefreshSeconds: 61,
    },
  }));

  // This config must be refused before the host tries to load the runtime or listen.
  await assert.rejects(startHost(path, 0), { code: 'LUXEL-S011', message: 'LUXEL-S011 (config-invalid)' });
});
