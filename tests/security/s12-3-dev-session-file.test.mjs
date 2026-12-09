// Sprint 12.3 (D13): the development session file belongs to `luxel dev`. luxel-host never keeps
// sessions in a file: with LUXEL_DEV_SESSION_FILE set it does not start, whatever LUXEL_ENV says,
// and it writes nothing. (The store's own cases: packages/gateway/test/dev-session-file.test.ts.)
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { generateKeyPairSync, randomBytes } from 'node:crypto';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { ROOT, templateApp } from '../helpers/template-app.mjs';
import { command } from './provenance-fixture.mjs';

const HOST = join(ROOT, 'packages', 'gateway', 'dist', 'src', 'cli.js');

test('luxel-host does not start with LUXEL_DEV_SESSION_FILE set (development, production, no LUXEL_ENV) and writes no file', () => {
  const app = templateApp();
  const file = join(app.dir, 'dev-sessions');
  const { publicKey } = generateKeyPairSync('ed25519');
  const production = { LUXEL_HOSTS: 'localhost', LUXEL_PROVENANCE_KEYS: `test:${publicKey.export({ format: 'jwk' }).x}` };
  try {
    for (const env of ['development', 'production', undefined]) {
      const result = spawnSync(process.execPath, [HOST, 'luxel.config.json'], {
        cwd: app.dir,
        encoding: 'utf8',
        timeout: 20_000,
        env: { ...process.env, PORT: '0', LUXEL_VIEW_KEYS: `t:${randomBytes(32).toString('base64')}`, LUXEL_DEV_SESSION_FILE: file, LUXEL_ENV: env ?? '', ...(env === 'production' ? production : {}) },
      });
      assert.equal(result.status, 1, `LUXEL_ENV=${env}: exit 1 (stdout: ${result.stdout}; stderr: ${result.stderr})`);
      assert.match(result.stderr, /not starting: LUXEL-S006 \(dev-session-file-set\); see /);
      assert.equal(existsSync(file), false);
    }
  } finally {
    app.remove();
  }
});

test('production reports the dev session file and all missing required variables in one safe refusal', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'luxel-dev-session-refusal-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, 'private-dev-sessions');
  const result = command([HOST, 'luxel.config.json'], dir, { LUXEL_ENV: 'production', LUXEL_DEV_SESSION_FILE: file });
  assert.equal(result.status, 1, result.stdout + result.stderr);
  assert.equal(result.stdout, '');
  assert.equal(result.stderr, 'luxel-host: not starting: LUXEL-S006 (dev-session-file-set); ' +
    'LUXEL-S002 (env-required-in-production) var=LUXEL_VIEW_KEYS; ' +
    'LUXEL-S002 (env-required-in-production) var=LUXEL_HOSTS; ' +
    'LUXEL-S002 (env-required-in-production) var=LUXEL_PROVENANCE_KEYS; see docs/guide/reference/start-up-codes.md\n');
  assert.equal(existsSync(file), false);
});
