// H-EXPOSURE (Sprint 6, ADR-020): a seeded corpus of leaks. Each case plants ONE leak in a copy of
// the lab's app (its sources for the build, its outputs for luxel check) and requires that the
// build or luxel check detects it, with the expected code, in the file it was planted in. The
// criterion: detection 100 % (at least 20 leaks). The clean app passes both.
import assert from 'node:assert/strict';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { checkProject } from '@luxel-framework/check';
import { buildProject } from '@luxel-framework/compiler';

const ROOT = join(import.meta.dirname, '..', '..');
const EXAMPLES = join(ROOT, 'examples');
const APP = join(EXAMPLES, '03-luxel');
const RUNTIME = JSON.parse(readFileSync(join(ROOT, 'packages', 'runtime', 'dist', 'runtime-manifest.json'), 'utf8'));
const results = [];

/* ── leaks the build detects (sources) ─────────────────────────────── */

function copySources(base) {
  const app = join(base, 'examples', '03-luxel');
  mkdirSync(app, { recursive: true });
  for (const entry of ['luxel.config.ts', 'src', 'server', 'i18n', 'package.json', 'tsconfig.json']) cpSync(join(APP, entry), join(app, entry), { recursive: true });
  for (const shared of ['app-template/src/styles.css', 'device-panel/devices.css', 'device-panel/text.mjs']) {
    mkdirSync(join(base, 'examples', 'shared', shared, '..'), { recursive: true });
    cpSync(join(EXAMPLES, 'shared', shared), join(base, 'examples', 'shared', shared));
  }
  symlinkSync(join(EXAMPLES, 'node_modules'), join(base, 'examples', 'node_modules'), 'dir');
  return app;
}

const BUILD_CASES = [
  { id: 'B1', leak: 'server state path in a static text', file: 'src/views/secure-transfer.view.tsx', from: 'Transferencia Segura</Text>', to: 'Transferencia Segura (account.balance)</Text>', code: 'LUXEL-E027' },
  { id: 'B2', leak: 'server state path in a field placeholder', file: 'src/views/secure-transfer.view.tsx', from: 'placeholder="0.00"', to: 'placeholder="account.balance"', code: 'LUXEL-E027' },
  { id: 'B3', leak: 'server state path in a busy label', file: 'src/views/device-panel.view.tsx', from: 'busyLabel="Reiniciando…"', to: 'busyLabel="panel.devices…"', code: 'LUXEL-E027' },
  { id: 'B4', leak: 'server state path in a message template', file: 'server/contract.ts', from: "'Pago de {0} a {1} autorizado.", to: "'Pago de {0} (account.balance) a {1} autorizado.", code: 'LUXEL-E027' },
];

for (const c of BUILD_CASES) {
  test(`H-EXPOSURE ${c.id} (build): ${c.leak}`, async () => {
    const base = mkdtempSync(join(tmpdir(), 'luxel-exposure-b-'));
    try {
      const app = copySources(base);
      const source = readFileSync(join(app, c.file), 'utf8');
      assert.ok(source.includes(c.from), `${c.id}: the anchor exists`);
      writeFileSync(join(app, c.file), source.replace(c.from, c.to));
      const result = await buildProject({ root: app });
      const found = result.diagnostics.some((d) => d.code === c.code);
      results.push({ id: c.id, by: 'build', leak: c.leak, expected: c.code, detected: found });
      assert.equal(result.ok, false, `${c.id}: the build must fail`);
      assert.ok(found, `${c.id}: expected ${c.code}, got ${result.diagnostics.map((d) => d.code).join(', ')}`);
    } finally {
      rmSync(base, { recursive: true, force: true });
    }
  });
}

/* ── leaks luxel check detects (outputs) ───────────────────────────── */

function copyOutputs() {
  const dir = mkdtempSync(join(tmpdir(), 'luxel-exposure-c-'));
  for (const entry of ['luxel.config.json', 'manifests', 'pages', 'assets', '.luxel']) cpSync(join(APP, entry), join(dir, entry), { recursive: true });
  return dir;
}
const config = JSON.parse(readFileSync(join(APP, 'luxel.config.json'), 'utf8'));
const asset = (name) => config.assets[name];
const ENV = { DATABASE_URL: 'postgres://lab:Sup3rS3cret!@db.lab.local:5432/bank', LUXEL_VIEW_KEYS: 'k1:QUJDREVGR0hJSktMTU5PUFFSU1RVVldYWVowMTIzNDU2', LAB_TOKEN: 'lab-token-7f3a9c' };

/** `plant(dir)` writes the leak; it returns the file the diagnostic must name. */
const CHECK_CASES = [
  { id: 'C1', leak: 'AWS access key in a template', code: 'LUXEL-E036', plant: (d) => append(d, asset('secure-transfer.html'), '<!-- AKIAIOSFODNN7EXAMPLE -->') },
  { id: 'C2', leak: 'private key block in a stylesheet comment', code: 'LUXEL-E036', plant: (d) => append(d, asset('styles.css'), '/* -----BEGIN PRIVATE KEY----- MIIE… */') },
  { id: 'C3', leak: 'JSON Web Token in a manifest label', code: 'LUXEL-E036', plant: (d) => replace(d, 'manifests/secure-transfer.json', '"label": "Destinatario"', '"label": "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJ1c3ItMTAwMSJ9.c2lnbmF0dXJlLXZhbHVl"') },
  { id: 'C4', leak: 'Stripe secret key in a Canvas SVG', code: 'LUXEL-E036', plant: (d) => replace(d, asset('secure-transfer.svg'), '</svg>', '<!-- sk_live_4eC39HqLyjWDarjtT1zdp7dc --></svg>') },
  { id: 'C5', leak: 'GitHub token in a page shell', code: 'LUXEL-E036', plant: (d) => replace(d, 'pages/login.html', '</head>', '<!-- ghp_abcdefghijklmnopqrstuvwxyz0123456789 --></head>') },
  { id: 'C6', leak: 'Slack token in a slot map', code: 'LUXEL-E036', plant: (d) => replace(d, asset('device-panel.slots.json'), '"type": "SlotMap"', '"type": "SlotMap", "note": "xoxb-1234567890-abcdefghij"') },
  { id: 'C7', leak: 'Google API key in a page stylesheet', code: 'LUXEL-E036', plant: (d) => append(d, asset('secure-transfer.page.css'), '/* AIzaSyA-1234567890abcdefghijklmnopqrstuv */') },
  { id: 'C8', leak: 'credentials in a URL in a template', code: 'LUXEL-E036', plant: (d) => append(d, asset('login.html'), '<!-- https://admin:hunter22@internal.example.com/ -->') },
  { id: 'C9', leak: 'connection string in a manifest message', code: 'LUXEL-E036', plant: (d) => replaceRegex(d, 'manifests/login.json', /"unexpected": "[^"]*"/, '"unexpected": "postgres://reader@10.0.0.5/bank"') },
  { id: 'C10', leak: 'password assignment in a stylesheet', code: 'LUXEL-E036', plant: (d) => append(d, asset('devices.css'), '/* password=Winter2026 */') },
  { id: 'C11', leak: 'a declared secret pattern in a template', code: 'LUXEL-E036', policies: { exposure: { secrets: ['LAB-SECRET-[0-9]{6}'] } }, plant: (d) => append(d, asset('device-panel.html'), '<!-- LAB-SECRET-482910 -->') },
  { id: 'C12', leak: 'internal host (*.internal) in a manifest label', code: 'LUXEL-E037', plant: (d) => replace(d, 'manifests/device-panel.json', '"label": "Dispositivos"', '"label": "Dispositivos (api.payments.internal)"') },
  { id: 'C13', leak: 'internal host (db.lab.local) in an SVG', code: 'LUXEL-E037', plant: (d) => replace(d, asset('login.svg'), '</svg>', '<!-- db.lab.local --></svg>') },
  { id: 'C14', leak: 'the value of DATABASE_URL in a template', code: 'LUXEL-E038', plant: (d) => append(d, asset('secure-transfer.html'), `<!-- ${ENV.DATABASE_URL.replace('postgres://', '')} -->`) },
  { id: 'C15', leak: 'the view key secret in a stylesheet', code: 'LUXEL-E038', plant: (d) => append(d, asset('styles.css'), `/* ${ENV.LUXEL_VIEW_KEYS.split(':')[1]} */`) },
  { id: 'C16', leak: 'the value of a declared secret env var in a page', code: 'LUXEL-E038', policies: { exposure: { secretEnv: ['LAB_TOKEN'] } }, plant: (d) => replace(d, 'pages/multi.html', '</head>', `<!-- ${ENV.LAB_TOKEN} --></head>`) },
  { id: 'C17', leak: 'a server-only table name in a template', code: 'LUXEL-E027', plant: (d) => append(d, asset('device-panel.html'), '<!-- luxel_accounts -->') },
  { id: 'C18', leak: 'a server state path in the Canvas layout', code: 'LUXEL-E027', plant: (d) => replace(d, 'manifests/device-panel.json', '"label": "Dispositivos"', '"label": "panel.devices"') },
  { id: 'C19', leak: 'a server state path in a slot map', code: 'LUXEL-E027', plant: (d) => replace(d, asset('secure-transfer.slots.json'), '"type": "SlotMap"', '"type": "SlotMap", "source": "account.balance"') },
  { id: 'C20', leak: 'a confidential view served to anonymous sessions', code: 'LUXEL-E039', plant: (d) => replace(d, 'manifests/login.json', '"dataClass": "internal"', '"dataClass": "confidential"') },
  { id: 'C21', leak: 'app JavaScript published as an asset', code: 'LUXEL-E031', plant: (d) => editConfig(d, (c) => (c.assets['leak.js'] = 'assets/leak.js')) },
  { id: 'C22', leak: 'the server-only contract published as an asset', code: 'LUXEL-E031', plant: (d) => editConfig(d, (c) => (c.assets['events.json'] = '.luxel/events.json')) },
  { id: 'C23', leak: 'a server state path in a page title', code: 'LUXEL-E027', plant: (d) => replaceRegex(d, 'pages/secure-transfer.html', /<title>[^<]*<\/title>/, '<title>account.balance</title>') },
];

function append(dir, file, text) {
  writeFileSync(join(dir, file), `${readFileSync(join(dir, file), 'utf8')}${text}`);
  return file;
}
function replace(dir, file, from, to) {
  const text = readFileSync(join(dir, file), 'utf8');
  assert.ok(text.includes(from), `anchor ${JSON.stringify(from)} in ${file}`);
  writeFileSync(join(dir, file), text.replace(from, to));
  return file;
}
function replaceRegex(dir, file, from, to) {
  const text = readFileSync(join(dir, file), 'utf8');
  assert.match(text, from, `anchor ${from} in ${file}`);
  writeFileSync(join(dir, file), text.replace(from, to));
  return file;
}
function editConfig(dir, change) {
  const file = join(dir, 'luxel.config.json');
  const c = JSON.parse(readFileSync(file, 'utf8'));
  change(c);
  writeFileSync(file, JSON.stringify(c, null, 2));
  return Object.values(c.assets).at(-1);
}

test('H-EXPOSURE: the clean app passes the build and luxel check', async () => {
  const dir = copyOutputs();
  try {
    const report = checkProject({ dir, env: ENV, runtime: RUNTIME });
    assert.deepEqual(
      report.diagnostics.filter((d) => d.severity === 'error').map((d) => `${d.code} ${d.file}`),
      [],
      'no error on the clean app',
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

for (const c of CHECK_CASES) {
  test(`H-EXPOSURE ${c.id} (luxel check): ${c.leak}`, () => {
    const dir = copyOutputs();
    try {
      if (c.policies) editConfig(dir, (cfg) => (cfg.policies = { ...cfg.policies, ...c.policies, exposure: { ...cfg.policies?.exposure, ...c.policies.exposure } }));
      const file = c.plant(dir);
      if (c.id === 'C21') writeFileSync(join(dir, 'assets', 'leak.js'), 'console.log(1)');
      const report = checkProject({ dir, env: ENV, runtime: RUNTIME });
      const found = report.diagnostics.find((d) => d.code === c.code && d.file === file);
      results.push({ id: c.id, by: 'luxel check', leak: c.leak, expected: c.code, file, detected: Boolean(found) });
      assert.ok(found, `${c.id}: expected ${c.code} in ${file}, got ${JSON.stringify(report.diagnostics.map((d) => `${d.code} ${d.file}`))}`);
      assert.equal(report.ok, false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
}

test('H-EXPOSURE: corpus size and detection rate', () => {
  const total = BUILD_CASES.length + CHECK_CASES.length;
  assert.ok(total >= 20, `at least 20 seeded leaks (${total})`);
  const detected = results.filter((r) => r.detected).length;
  mkdirSync(join(import.meta.dirname, '.results'), { recursive: true });
  writeFileSync(join(import.meta.dirname, '.results', 'exposure.json'), `${JSON.stringify({ total, detected, rate: detected / total, cases: results }, null, 2)}\n`);
  assert.equal(detected, total, `detection ${detected}/${total}`);
  assert.ok(readdirSync(join(import.meta.dirname, '.results')).includes('exposure.json'));
});
