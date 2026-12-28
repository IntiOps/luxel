import assert from 'node:assert/strict';
import { appendFileSync, cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { ROOT } from '../helpers/template-app.mjs';
import { CLI_PATH, HOST_PATH, SIGUSR1, command, installFixture, launchService, protect, serviceFixture, signFixture, success, viewEnv } from './provenance-fixture.mjs';
import { SERVICE_HARNESS_SKIP } from '../helpers/service-harness.mjs';

const off = { LUXEL_PROVENANCE_LEVEL: 'off' };
const forcedOff = { ...off, LUXEL_PROVENANCE_FORCE_OFF: '1' };

function startEvent(stdout) {
  const line = stdout.split('\n').find((line) => line.includes('"msg":"luxel.start"'));
  assert.ok(line, stdout);
  return JSON.parse(line);
}

function starts(result) {
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.match(result.stdout, /^luxel-host: serving /m);
}

function refuses(result, refusal) {
  assert.equal(result.status, 1, result.stdout + result.stderr);
  assert.match(result.stderr, refusal);
  assert.doesNotMatch(result.stdout, /gateway entry loaded|luxel\.start|luxel-host: serving/);
}

const levelRefusal = /LUXEL-S065 \(provenance-start-environment\) reason=provenance-level;/;
const gitRefusal = /LUXEL-S061 \(provenance-build-files\) reason=git;/;

test('A10: provenance levels and the deployed .git rule', { skip: SERVICE_HARNESS_SKIP }, async (t) => {
  const root = serviceFixture(t);
  const tools = join(root, 'tools');
  const app = join(root, 'app');
  success(command([join(ROOT, 'packages/create-luxel/bin.mjs'), app], root));
  const pkg = JSON.parse(readFileSync(join(app, 'package.json'), 'utf8'));
  await installFixture(tools, Object.keys(pkg.dependencies));
  cpSync(join(tools, 'node_modules'), join(app, 'node_modules'), { recursive: true });
  cpSync(join(ROOT, 'package-lock.json'), join(app, 'package-lock.json'));
  const cli = join(tools, CLI_PATH);
  success(command([cli, 'build'], app));
  appendFileSync(join(app, HOST_PATH.replace(/cli\.js$/, 'host-cli.js')), '\nconsole.log("gateway entry loaded");\n');
  const key = signFixture(tools, app);
  protect(app);

  const start = (env = {}, options = {}) => launchService({ dir: app, env: { ...viewEnv, ...env }, ...options });
  const production = { LUXEL_ENV: 'production', LUXEL_PROVENANCE_KEYS: key };
  const strict = { ...production, LUXEL_PROVENANCE_LEVEL: 'strict' };

  for (const [name, env, label] of [
    ['explicit strict', strict, 'strict'],
    ['unset', production, 'strict'],
    ['off', off, 'off'],
    ['off with a force flag in development', forcedOff, 'off'],
    ['forced off with NODE_ENV', { ...forcedOff, NODE_ENV: 'production' }, 'off (forced)'],
    ['forced off with LUXEL_ENV', { ...forcedOff, LUXEL_ENV: 'production' }, 'off (forced)'],
  ]) {
    await t.test(`${name}: reports the level at start, in health, and in telemetry`, async (sub) => {
      let health;
      const result = await start(env, { async onServing(stdout) {
        const { port } = startEvent(stdout);
        const response = await fetch(`http://127.0.0.1:${port}/healthz`, { headers: { Host: 'localhost' } });
        health = { status: response.status, contentType: response.headers.get('content-type'), body: await response.text() };
      } });
      starts(result);
      await sub.test('start line', () => {
        const line = result.stdout.split('\n').find((line) => line.startsWith('luxel-host: serving '));
        assert.ok(line.endsWith(`provenance: ${label}`), line);
      });
      await sub.test('health response', () => {
        assert.equal(health.status, 200);
        assert.equal(health.contentType, 'application/json');
        // 0.6.0 (ADR-075 A1.9): the body gains `controls`, `ok` while the control lists are readable.
        assert.deepEqual(JSON.parse(health.body), { status: 'ok', provenance: label, controls: 'ok' });
      });
      await sub.test('start event', () => assert.equal(startEvent(result.stdout).provenance_level, label));
    });
  }

  for (const name of ['NODE_ENV', 'LUXEL_ENV']) {
    await t.test(`${name}=production refuses off without an exact force flag`, async () => {
      const env = { ...production, [name]: 'production' };
      if (name === 'NODE_ENV') delete env.LUXEL_ENV;
      starts(await start(env));
      for (const flag of [undefined, 'true']) {
        refuses(await start({ ...env, ...off, LUXEL_PROVENANCE_FORCE_OFF: flag }), levelRefusal);
      }
      starts(await start({ ...env, ...forcedOff }));
    });
  }

  await t.test('unknown and empty level values refuse even in development', async () => {
    starts(await start());
    for (const level of ['workspace', '']) {
      refuses(await start({ LUXEL_PROVENANCE_LEVEL: level }), levelRefusal);
    }
  });

  await t.test('off skips both tree and start-environment verification', async () => {
    starts(await start(strict));
    const added = join(app, 'extra.txt');
    writeFileSync(added, 'added after signing');
    try {
      refuses(await start(strict), /LUXEL-S061 \(provenance-build-files\) count=1;/);
      starts(await start({ ...off, LUXEL_PROVENANCE_KEYS: key }));
      starts(await start({ ...production, ...forcedOff, NODE_PATH: '/nonexistent' }));
    } finally {
      rmSync(added);
    }
  });

  for (const [name, path, add] of [
    ['directory', 'server/.git', (path) => mkdirSync(path)],
    ['file', '.git', (path) => writeFileSync(path, 'gitdir: ../metadata\n')],
  ]) {
    await t.test(`a .git ${name} is refused on every deployed start`, async (sub) => {
      for (const [trigger, env, override] of [
        ['NODE_ENV', { NODE_ENV: 'production' }, forcedOff],
        ['LUXEL_ENV', production, forcedOff],
        ['keys only', { LUXEL_PROVENANCE_KEYS: key }, off],
      ]) {
        for (const level of [{ LUXEL_PROVENANCE_LEVEL: 'strict' }, override]) {
          const settings = { ...env, ...level };
          await sub.test(`${trigger} at ${level.LUXEL_PROVENANCE_LEVEL}`, async () => {
            starts(await start(settings));
            const entry = join(app, path);
            add(entry);
            try {
              starts(await start());
              refuses(await start(settings), gitRefusal);
              const args = [...SIGUSR1, HOST_PATH, 'luxel.config.json', '--check'];
              refuses(await start(settings, { args }), gitRefusal);
            } finally {
              rmSync(entry, { recursive: true });
            }
          });
        }
      }
    });
  }
});
