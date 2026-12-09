import assert from 'node:assert/strict';
import childProcess from 'node:child_process';
import { generateKeyPairSync } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { startEnvironment } from '../../packages/gateway/dist/src/cli.js';
import { ROOT } from '../helpers/template-app.mjs';
import { SIGUSR1, cleanEnv, command, spawnService, viewEnv } from './provenance-fixture.mjs';

test('the fixture forwards explicit host environments unchanged', async (t) => {
  // Inspect the spawn options without requiring permission to change UID.
  const spawn = t.mock.method(childProcess, 'spawn', () => undefined);
  syncBuiltinESMExports();
  t.after(() => {
    spawn.mock.restore();
    syncBuiltinESMExports();
  });
  const spawnEnv = (args, dir, env) => {
    spawnService(args, dir, env);
    return spawn.mock.calls.at(-1).arguments[2].env;
  };

  await t.test('production without view keys reports LUXEL-S002', (sub) => {
    const dir = mkdtempSync(join(tmpdir(), 'luxel-missing-view-keys-'));
    sub.after(() => rmSync(dir, { recursive: true, force: true }));
    const cli = join(ROOT, 'packages/gateway/dist/src/cli.js');
    const { publicKey } = generateKeyPairSync('ed25519');
    const env = {
      ...cleanEnv, PORT: '0', LUXEL_HOSTS: 'localhost', LUXEL_ENV: 'production',
      LUXEL_PROVENANCE_KEYS: `test:${publicKey.export({ format: 'jwk' }).x}`,
    };
    const args = [...SIGUSR1, cli, 'luxel.config.json'];
    const forwarded = spawnEnv(args, dir, env);
    // The CLI checks required variables before it reads the signed release or connects to a store.
    const result = command(args, dir, forwarded);
    assert.equal(result.status, 1, result.stdout + result.stderr);
    assert.match(result.stderr, /^luxel-host: not starting: LUXEL-S002 \(env-required-in-production\) var=LUXEL_VIEW_KEYS; see /);
    assert.deepEqual(forwarded, env);
  });

  await t.test('enabling access logs leaves gateway logging at its host default', () => {
    const env = { LUXEL_ACCESS_LOG: '1' };
    const forwarded = spawnEnv([], ROOT, env);
    assert.equal(forwarded.LUXEL_GATEWAY_LOG, undefined);
    assert.deepEqual(forwarded, env);
  });
});

test('A4: the flag check recognizes both spellings even for flags unavailable on this Node version', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'luxel-env-parser-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const env = { ...process.env };
  const argv = process.execArgv;
  const expected = (reason) => ({ code: 'LUXEL-S065', params: { reason } });
  try {
    // Update the native environment too: os.homedir() still sees the original HOME
    // when the test only replaces the JavaScript process.env object.
    for (const name of Object.keys(process.env)) delete process.env[name];
    Object.assign(process.env, cleanEnv);
    assert.equal(homedir(), cleanEnv.HOME, 'the native HOME must match the clean service environment');
    process.execArgv = [...SIGUSR1, '--no-warnings'];
    assert.equal(startEnvironment(root), undefined);
    for (const flag of [
      '-r', '--require', '--import', '--loader', '--experimental-loader', '-C', '--conditions',
      '--preserve-symlinks', '--preserve-symlinks-main', '--experimental-vm-modules',
      '--experimental-policy', '--policy-integrity', '--experimental-default-type',
      '--experimental-detect-module', '--no-experimental-detect-module', '--no-experimental-require-module',
      '--config-file', '--default-config-file', '--experimental-config-file', '--experimental-default-config-file',
      '--env-file', '--env-file-if-exists', '--inspect', '--inspect-brk', '--inspect-wait', '--inspect-port',
      '--debug-port', '--snapshot-blob', '--experimental-network-imports', '-e', '--eval', '-p', '--print',
      '--openssl-config', '--openssl-shared-config',
    ]) {
      for (const spelling of new Set([flag, flag.slice(0, 2) + flag.slice(2).replaceAll('-', '_')])) {
        const option = `${spelling}=fixture`;
        process.execArgv = [...SIGUSR1, option];
        assert.deepEqual(startEnvironment(root), expected('exec-argv'), option);
        process.execArgv = SIGUSR1;
        process.env.NODE_OPTIONS = `"${option}"`;
        assert.deepEqual(startEnvironment(root), expected('node-options'), option);
        delete process.env.NODE_OPTIONS;
      }
    }
    if (SIGUSR1.length) {
      process.execArgv = ['--no-warnings'];
      assert.deepEqual(startEnvironment(root), expected('sigusr1'));
      process.env.NODE_OPTIONS = '--disable_sigusr1';
      assert.equal(startEnvironment(root), undefined);
      process.execArgv = ['--no-disable-sigusr1'];
      assert.deepEqual(startEnvironment(root), expected('sigusr1'));
    }
  } finally {
    for (const name of Object.keys(process.env)) delete process.env[name];
    Object.assign(process.env, env);
    process.execArgv = argv;
  }
});

test('A4/A5: the direct entry refuses unsafe flags and in-repo package context even for --check', () => {
  const cli = join(ROOT, 'packages/gateway/dist/src/cli.js');
  const { publicKey } = generateKeyPairSync('ed25519');
  const env = { ...viewEnv, LUXEL_ENV: 'production', LUXEL_PROVENANCE_KEYS: `test:${publicKey.export({ format: 'jwk' }).x}` };
  const dir = join(ROOT, 'examples/03-luxel');
  const unsafe = command([...SIGUSR1, '--conditions=fixture', cli, 'luxel.config.json', '--check'], dir, env);
  assert.equal(unsafe.status, 1, unsafe.stdout + unsafe.stderr);
  assert.match(unsafe.stderr, /LUXEL-S065 \(provenance-start-environment\) reason=exec-argv;/);
  const member = command([...SIGUSR1, cli, 'luxel.config.json', '--check'], dir, env);
  assert.equal(member.status, 1, member.stdout + member.stderr);
  assert.match(member.stderr, /LUXEL-S061 \(provenance-build-files\) reason=ancestor;/);
});

test('A4: npm and OpenSSL settings are refused without invoking npm or loading the gateway', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'luxel-start-settings-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const cli = join(ROOT, 'packages/gateway/dist/src/cli.js');
  const { publicKey } = generateKeyPairSync('ed25519');
  const env = { ...viewEnv, LUXEL_ENV: 'production', LUXEL_PROVENANCE_KEYS: `test:${publicKey.export({ format: 'jwk' }).x}` };
  const start = (extra = {}) => command([...SIGUSR1, cli, 'luxel.config.json', '--check'], dir, { ...env, ...extra });
  const check = (extra, reason) => {
    const result = start(extra);
    assert.equal(result.status, 1, result.stdout + result.stderr);
    assert.match(result.stderr, new RegExp(`LUXEL-S065 \\(provenance-start-environment\\) reason=${reason};`));
  };
  check({ OPENSSL_CONF: '/dev/null' }, 'node-environment');
  check({ NODE_COMPILE_CACHE_PORTABLE: '' }, 'node-environment');
  check({ NpM_CoNfIg_NoDe_OpTiOnS: '--conditions=fixture' }, 'npm-node-options');
  writeFileSync(join(dir, 'fixture-npmrc'), 'node-options=--conditions=fixture\n');
  check({ NPM_CONFIG_GLOBALCONFIG: join(dir, 'fixture-npmrc') }, 'npmrc');
});
