// 0.2.0-beta.1, B1: the start-up codes, their reference page and the sources agree, no start-up refusal is free
// text, and every parameter a refusal may print is a closed set or a count.
import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { SUPPORT_MATRIX_CODES } from '@luxel-framework/check';
import { START_CODES } from '../../packages/gateway/dist/src/start-codes.js';

const ROOT = join(import.meta.dirname, '..', '..');
const PAGE = readFileSync(join(ROOT, 'docs', 'guide', 'reference', 'start-up-codes.md'), 'utf8');
const HOST = readFileSync(join(ROOT, 'packages', 'gateway', 'src', 'host.ts'), 'utf8');
const CODES = readFileSync(join(ROOT, 'packages', 'gateway', 'src', 'start-codes.ts'), 'utf8');

/** Every TypeScript source of the packages (no tests, no build output). */
const sources = () =>
  readdirSync(join(ROOT, 'packages')).flatMap((pkg) => {
    const dir = join(ROOT, 'packages', pkg, 'src');
    if (!existsSync(dir)) return [];
    const files = readdirSync(dir, { recursive: true }).filter((name) => name.endsWith('.ts') && !name.endsWith('.d.ts'));
    return files.map((name) => ({ path: join(dir, name), text: readFileSync(join(dir, name), 'utf8') }));
  });

test('B1: the reference page documents exactly the start-up codes, each under its own name', () => {
  const documented = Object.fromEntries([...PAGE.matchAll(/^### (LUXEL-[A-Z]\d{3}) \(([A-Za-z0-9-]+)\)$/gm)].map((m) => [m[1], m[2]]));
  assert.deepEqual(documented, { ...START_CODES });
  assert.ok(Object.keys(documented).length > 30, 'control: the sections were read');
  assert.deepEqual(Object.keys(START_CODES).filter((c) => c.startsWith('LUXEL-M')).sort(), Object.values(SUPPORT_MATRIX_CODES).sort());
});

test('B1: LUXEL-S011 directs readers to the host config reader for grammar errors', () => {
  const section = PAGE.split(/^### LUXEL-S011 .*$/m)[1].split(/^### /m)[0];
  assert.match(section, /\breadHostConfig\b/);
  assert.doesNotMatch(section, /luxel check/);
});

test('M1: the production checklist lists the provenance and revocation start-up codes', () => {
  const production = readFileSync(join(ROOT, 'docs', 'production.md'), 'utf8');
  const checklist = production.split(/^## 2\./m)[0];
  assert.match(checklist, /`LUXEL-S060` (?:to|through) `LUXEL-S064`/, 'the checklist gives the full range of codes');
});

test('B1: every quoted S code is documented, and every documented S code is raised', () => {
  const requestTime = [...PAGE.matchAll(/^### Request-time (LUXEL-S\d{3}) \([A-Za-z0-9-]+\)$/gm)].map((m) => m[1]);
  const quotedCodes = (text) => [...text.matchAll(/(['"`])(LUXEL-S\d{3})\1/g)].map((m) => m[2]);
  const files = sources().filter((file) => !file.path.endsWith(join('gateway', 'src', 'start-codes.ts')));
  const raised = new Set(files.flatMap((file) => quotedCodes(file.text)));
  for (const code of new Set([...raised, ...quotedCodes(CODES)])) assert.ok(Object.hasOwn(START_CODES, code) || requestTime.includes(code), `${code} is quoted but undocumented`);
  for (const code of Object.keys(START_CODES).filter((c) => c.startsWith('LUXEL-S'))) assert.ok(raised.has(code), `${code} is documented but never raised`);
  assert.ok(requestTime.includes('LUXEL-S049'), 'LUXEL-S049 is documented as a request-time code');
  for (const code of requestTime) {
    assert.ok(!Object.hasOwn(START_CODES, code), `${code} is a request-time code`);
    assert.ok(raised.has(code), `${code} is documented but never raised`);
  }
});

test('B1: every HostStartError is built from a code; the start path of the host builds no free-text refusal', () => {
  const built = sources().flatMap((file) => [...file.text.matchAll(/new HostStartError\(\s*([^,)]*)/g)].map((m) => ({ file: file.path, arg: m[1].trim() })));
  assert.ok(built.length > 30, `control: the constructions were found (${built.length})`);
  const expressions = new Set(['first.code', 'cause', 'code', 'streamed.code', 'refusal.code as StartCode', 'unsupported.code as StartCode']);
  for (const { file, arg } of built) assert.ok(/^'LUXEL-[SM]\d{3}'$/.test(arg) || expressions.has(arg), `${file}: new HostStartError(${arg}`);
  // From startHost's body up to the gateway it creates (what follows runs per request): only coded refusals.
  const start = HOST.indexOf('async function runHost(');
  const end = HOST.indexOf('  const gateway = createGateway({', start);
  assert.ok(start > 0 && end > start, 'control: the start path was found');
  const body = HOST.slice(start, end);
  assert.ok(!/throw new (?!HostStartError\()[A-Za-z]*\(/.test(body), 'the start path throws something other than a HostStartError');
  // 2026-12-07 (RT3B-3 integration): startHost delegates to startHostWithJwksClock (same B1 wrapper, plus a test clock).
  assert.match(HOST, /export function startHost\([^\n]*\{\n {2}return startHostWithJwksClock\(configPath, port, listenHost\);\n\}/, 'startHost delegates to the coded start');
  assert.match(HOST, /export function startHostWithJwksClock\([^\n]*\{\n {2}\/\/ B1: [^\n]*\n {2}try \{\n {4}return runHost\(configPath, port, listenHost, jwksNow\)\.catch\(\(error: unknown\) => Promise\.reject\(coded\(error\)\)\);/, 'startHost codes whatever runHost throws');
});

test('B1: every parameter a refusal may print is a closed set or a count, documented on the page', () => {
  const block = CODES.split('const PARAMS = {')[1].split('} as const')[0];
  const params = [...block.matchAll(/^ {2}(\w+): (.*)$/gm)].map((m) => ({ name: m[1], check: m[2] }));
  assert.deepEqual(params.map((p) => p.name).sort(), ['binding', 'cause', 'count', 'kind', 'module', 'operation', 'reason', 'ref', 'source', 'store', 'var']);
  for (const { name, check } of params) {
    // A closed set (oneOf), a count, or the random reference log.ts makes; never an identifier grammar.
    const closed = /^oneOf\(/.test(check) || (name === 'count' && /Number\.isSafeInteger/.test(check)) || (name === 'ref' && /\^e-\[0-9a-f\]\{16\}\$/.test(check));
    assert.ok(closed, `${name}: ${check}`);
    assert.ok(PAGE.includes(`| \`${name}\` |`), `${name} is documented in the parameter table`);
  }
});

test('A9: production documents the standalone release and bootstrap refusals', () => {
  const production = readFileSync(join(ROOT, 'docs', 'guide', 'production.md'), 'utf8');
  assert.match(production, /node --disable-sigusr1 node_modules\/@luxel-framework\/gateway\/dist\/src\/cli\.js luxel\.config\.json/);
  assert.match(production, /standalone deploy directory/);
  assert.match(production, /access\(W_OK\)/);
  assert.match(production, /ProtectSystem=strict/);
  assert.match(production, /USER 65534:65534/);
  assert.match(production, /LUXEL-S060.*through.*LUXEL-S065/);
  assert.match(PAGE, /LUXEL-S065 \(provenance-start-environment\)/);
  for (const reason of ['ancestor', 'writable-tree', 'writable-resolution-path', 'global-resolution', 'sigusr1', 'npmrc']) {
    assert.ok(PAGE.includes(`| \`${reason}\` |`), reason);
  }
});

test('A10: operator docs describe provenance levels, the .git rule, and the health contract', () => {
  const guide = readFileSync(join(ROOT, 'docs/guide/production.md'), 'utf8');
  const upgrade = readFileSync(join(ROOT, 'docs/guide/upgrading-0.2.0.md'), 'utf8');
  const changelog = readFileSync(join(ROOT, 'CHANGELOG.md'), 'utf8');
  const security = changelog.split('## [0.2.0]')[1].split('### Security fixes')[1].split(/^### /m)[0];
  assert.match(guide, /\| `strict` \(default\) \|/);
  assert.match(guide, /\| `off` \|.*`LUXEL_PROVENANCE_FORCE_OFF=1`/);
  assert.match(guide, /`workspace` level.*0\.2\.0/);
  for (const field of ['provenance: strict', 'provenance: off', 'provenance: off (forced)', 'provenance_level', 'ok (level strict)']) {
    assert.ok(guide.includes(`\`${field}\``), field);
  }
  assert.match(guide, /`GET \/healthz` returns JSON with `status` and `provenance`/);
  assert.match(PAGE, /\| `git` \|/);
  assert.match(PAGE, /\| `provenance-level` \|/);
  assert.match(upgrade, /`\.git`[\s\S]*including `off \(forced\)`/);
  assert.match(upgrade, /`\/healthz`.*JSON/);
  assert.match(security, /provenance levels/);
});
