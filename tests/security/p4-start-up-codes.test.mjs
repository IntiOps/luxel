import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { closeSync, mkdirSync, mkdtempSync, openSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { ROOT } from '../helpers/template-app.mjs';

const HOST_CLI = join(ROOT, 'packages', 'gateway', 'dist', 'src', 'cli.js');
const VIEW = 'private-p4-counter';
const EVENT = 'private.bump';

function checkRefusal(t, lockScope, store, expected) {
  const dir = mkdtempSync(join(tmpdir(), 'luxel-p4-start-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const json = (file, value) => writeFileSync(join(dir, file), JSON.stringify(value));
  symlinkSync(join(ROOT, 'node_modules'), join(dir, 'node_modules'), 'dir');
  mkdirSync(join(dir, '.luxel'));
  json('luxel.config.json', {
    runtime: '@luxel-framework/runtime', bindings: 'bindings.mjs', events: 'events.mjs', assets: {},
    views: { [VIEW]: { page: 'page.html', manifest: 'manifest.json' } }, variants: { dom: { renderer: 'dom' } }, home: `/dom/${VIEW}`,
  });
  json('.luxel/events.json', { views: { [VIEW]: { lockScope, zones: {}, events: { [EVENT]: { fields: [] } } } } });
  json('manifest.json', {
    vsa: '0.9.0', type: 'StaticManifest', manifestVersion: '1.0.0', viewId: VIEW, title: 'Counter',
    requires: [{ name: 'zone.text', version: '^1.0.0' }], optional: [], trustDomain: 'self', dataClass: 'internal',
    zones: [{ zoneId: 'title', kind: 'text', label: 'Counter' }], events: [{ event: EVENT, fields: [] }],
  });
  writeFileSync(join(dir, 'page.html'), '<!doctype html><html><head></head><body></body></html>');
  writeFileSync(join(dir, 'events.mjs'), `
    import { defineEvent, eventRef } from '@luxel-framework/server';
    export const bump = defineEvent(eventRef('${VIEW}', '${EVENT}'), async (_input, ctx) => ctx);
  `);
  writeFileSync(join(dir, 'bindings.mjs'), `export const formatMoney = String;\nexport const eventStore = ${store};\n`);

  const stdout = openSync(join(dir, 'stdout'), 'w');
  const stderr = openSync(join(dir, 'stderr'), 'w');
  try {
    const run = spawnSync(process.execPath, [HOST_CLI, 'luxel.config.json'], {
      cwd: dir, stdio: ['ignore', stdout, stderr], timeout: 10_000,
      env: { PORT: '0', LUXEL_ENV: 'development', LUXEL_GATEWAY_LOG: '0', LUXEL_VIEW_KEYS: `p4:${Buffer.alloc(32, 47).toString('base64')}` },
    });
    assert.ifError(run.error);
    assert.equal(run.status, 1);
    assert.equal(readFileSync(join(dir, 'stdout'), 'utf8'), '');
    assert.equal(readFileSync(join(dir, 'stderr'), 'utf8'), `luxel-host: not starting: ${expected}; see docs/guide/reference/start-up-codes.md\n`);
  } finally {
    closeSync(stdout);
    closeSync(stderr);
  }
}

test('P4 host prints only the code and name when the event store lacks the required capability', (t) => {
  checkRefusal(t, 'user', '{}', 'LUXEL-S047 (event-store-no-lock-scope)');
});

test('P4 host prints only the code and name when a write view has no valid scope', (t) => {
  checkRefusal(t, 'private-p4-invalid-scope', '{}', 'LUXEL-S048 (write-without-lock-scope)');
});

test('P4 host treats an adapter-creation error with a spoofed code as invalid bindings', (t) => {
  const store = `{ get lockScope() { throw Object.assign(new Error('private-p4-binding-message'), { code: 'LUXEL-S047' }); } }`;
  checkRefusal(t, 'user', store, 'LUXEL-S030 (bindings-invalid)');
});
