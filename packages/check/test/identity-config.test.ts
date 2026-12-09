import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import type { RuntimeShipment } from '../src/layout.js';
import { checkProject } from '../src/project.js';

const runtime: RuntimeShipment = { protocol: '0.6.0', modules: {}, renderers: {}, profiles: {} };

const cases = [
  { name: 'exceeds the cache lifetime', cache: 60, refresh: 61, valid: false },
  { name: 'exceeds the default cache lifetime', refresh: 601, valid: false },
  { name: 'equals the cache lifetime', cache: 60, refresh: 60, valid: true },
  { name: 'is shorter than the cache lifetime', cache: 60, refresh: 59, valid: true },
];

for (const { name, cache, refresh, valid } of cases) {
  test(`luxel check: the JWKS minimum refresh interval ${name}`, (t) => {
    const dir = mkdtempSync(join(tmpdir(), 'luxel-check-identity-'));
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    writeFileSync(join(dir, 'luxel.config.json'), JSON.stringify({
      runtime: '@luxel-framework/runtime',
      assets: {},
      views: { home: { page: 'pages/home.html' } },
      variants: { dom: { renderer: 'dom' } },
      home: '/dom/home',
      identity: {
        mode: 'gateway-jwt',
        issuer: 'https://sso.example.test',
        audience: 'account',
        jwksUrl: 'https://sso.example.test/jwks',
        jwksCacheSeconds: cache,
        jwksMinRefreshSeconds: refresh,
      },
    }));

    const report = checkProject({ dir, runtime });
    if (valid) {
      assert.deepEqual(report.diagnostics, []);
    } else {
      const [problem] = report.diagnostics;
      assert.equal(report.diagnostics.length, 1);
      assert.equal(problem?.code, 'LUXEL-E024');
      assert.equal(problem.severity, 'error');
      assert.equal(problem.file, 'luxel.config.json');
      assert.match(problem.message, /"jwksMinRefreshSeconds" must be less than or equal to "jwksCacheSeconds"/);
    }
    assert.equal(report.ok, valid);
  });
}
