// S1-A logsafe cover reviews (owner decision 2026-12-05c), the three new blockers:
//   NB1  an error envelope is serialized from a fresh record of checked primitives: closed code and recovery, bounded
//        integers (an adapter's state version, the identity refusal writer's wait from a custom limiter), message
//        arguments copied once into a framework-owned array, and the protected-value check run on what is serialized;
//   NB2  a run with the grammar of a bundled store's session id or store key (43 base64url characters, any letters) is
//        protected at the refusal boundary, whatever its digits and capitals;
//   NB3  the LUXEL-M002 refusal never prints the store's own kind.
// (NB2's route labels and NB3's `luxel dev` output are covered by the unit suites of the gateway and the CLI.)
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { createGateway, createRateLimiter, hashSessionId, isSessionId, newSessionId, startHost } from '@luxel-framework/gateway';
import { parseViewKeys } from '../../packages/gateway/dist/src/view-token.js';
import { PROTOCOL_VERSION } from '../../packages/protocol/dist/src/index.js';
import { jwk, makeKeys, send, startJwksServer, startMemorySessionBackend } from './hosts/identity-kit.mjs';

const ROOT = join(import.meta.dirname, '..', '..');
const FETCH = { 'Sec-Fetch-Site': 'same-origin', 'Sec-Fetch-Mode': 'cors', 'Sec-Fetch-Dest': 'empty' };
const zones = [
  { zoneId: 'amount', kind: 'input', input: { inputType: 'text', maxLength: 64, required: true } },
  { zoneId: 'go', kind: 'action', action: { event: 'acct.pay' } },
  { zoneId: 'result', kind: 'status' },
];
const manifest = (viewId) => ({ vsa: PROTOCOL_VERSION, type: 'StaticManifest', manifestVersion: '1.0.0', viewId, title: viewId, requires: [{ name: 'zone.text', version: '^1.0.0' }], optional: [], trustDomain: 'app', dataClass: 'internal', zones, events: [{ event: 'acct.pay', fields: [{ name: 'amount', type: 'text' }], read: true }], addresses: zones.map((z) => z.zoneId), texts: ['{0}{1}', '{1}-{0}'] });
const closers = [];
after(async () => {
  for (const close of closers.reverse()) await close();
});

/** A valid bundled session id with no digit and no capital (the random generator can make one). */
function lowercaseId() {
  const letters = 'abcdefghijklmnopqrstuvwxyz_-';
  let id = '';
  for (let i = 0; i < 43; i += 1) id += letters[(i * 7 + 3) % letters.length];
  assert.ok(isSessionId(id), 'a valid bundled session id');
  assert.ok(!/\d/.test(id) && !/[A-Z]/.test(id));
  return id;
}

/** A gateway whose one public view refuses every event with what `refusal()` gives, the session `sid`. */
async function refusingGateway() {
  const sid = newSessionId();
  let refusal = () => ({ ok: false, code: 'VALIDATION', recovery: 'none', message: 'no' });
  const unlimited = () => createRateLimiter({ capacity: 100000, refillPerSecond: 100000 });
  const gateway = createGateway({
    views: [{ viewId: 'pub', public: true, load: async () => ({ stateVersion: 1, zones: { result: { text: 'hello' } } }), handleEvent: async () => refusal() }],
    manifests: (id) => manifest(id),
    viewKeys: parseViewKeys(`cf:${Buffer.alloc(32, 9).toString('base64')}`),
    rateLimiter: unlimited(),
    sessionStartLimiter: unlimited(),
    anonymousRateLimiter: unlimited(),
    publicRateLimiter: unlimited(),
    logger: () => {},
    resolveSession: async (cookie) => (cookie?.includes('s=') ? { id: sid, userId: null, csrfToken: 'csrf-token-of-the-test' } : null),
  });
  const server = createServer((req, res) => {
    if (!gateway.handle(req, res)) res.writeHead(404).end();
  });
  await new Promise((done) => server.listen(0, '127.0.0.1', done));
  closers.push(() => new Promise((done) => server.close(() => done())));
  const origin = `http://127.0.0.1:${server.address().port}`;
  const refuse = async (make) => {
    refusal = make;
    const state = await send(origin, '/_luxel/view/pub', { headers: { ...FETCH, Cookie: 's=1' } });
    const headers = { ...FETCH, Origin: origin, 'Content-Type': 'application/json', Avt: JSON.parse(state.text).viewToken, 'X-CSRF-Token': 'csrf-token-of-the-test', Cookie: 's=1' };
    return send(origin, '/_luxel/event', { method: 'POST', headers, body: JSON.stringify([PROTOCOL_VERSION, 'pub', 0, 1, ['x']]) });
  };
  return { sid, refuse };
}

test('NB1: an adapter refusal is serialized from checked primitives only (closed code and recovery, bounded version, arguments read once into a framework array)', async () => {
  const { sid, refuse } = await refusingGateway();
  const other = newSessionId();
  // Controls: well-formed refusals are sent as they are.
  const plain = await refuse(() => ({ ok: false, code: 'VALIDATION', recovery: 'none', message: 'Saldo insuficiente.' }));
  assert.equal(plain.status, 400, plain.text);
  assert.deepEqual(JSON.parse(plain.text), { e: 'VALIDATION', m: 'Saldo insuficiente.', r: 'none' });
  const conflict = await refuse(() => ({ ok: false, code: 'STATE_CONFLICT', recovery: 'refresh', message: [1, 'a', 'b'], stateVersion: 7 }));
  assert.equal(conflict.status, 409, conflict.text);
  assert.deepEqual(JSON.parse(conflict.text), { e: 'STATE_CONFLICT', m: [1, 'a', 'b'], r: 'refresh', v: 7 });

  // An app's own code in the protocol's grammar (capitals and underscores) is sent as it is.
  const own = await refuse(() => ({ ok: false, code: 'APP_DEFINED', recovery: 'none', message: 'no' }));
  assert.equal(own.status, 400, own.text);
  assert.deepEqual(JSON.parse(own.text), { e: 'APP_DEFINED', m: 'no', r: 'none' });

  // Unchecked fields: this request's session id in `recovery`, another's in `code`, an app object or key in either,
  // a state version that is not a bounded integer. Each is replaced by the generic 500.
  for (const [name, make] of [
    ['the session id in recovery', () => ({ ok: false, code: 'VALIDATION', recovery: sid, message: 'no' })],
    ['an unknown recovery', () => ({ ok: false, code: 'VALIDATION', recovery: 'hint-for-the-app', message: 'no' })],
    ['an object recovery', () => ({ ok: false, code: 'VALIDATION', recovery: { appKey: other }, message: 'no' })],
    ['another id as the code', () => ({ ok: false, code: other, recovery: 'none', message: 'no' })],
    ['a code outside the grammar', () => ({ ok: false, code: 'app-defined', recovery: 'none', message: 'no' })],
    ['an object code', () => ({ ok: false, code: { toJSON: () => other }, recovery: 'none', message: 'no' })],
    ['a String object as the message', () => ({ ok: false, code: 'VALIDATION', recovery: 'none', message: new String('no') })],
    ['an object state version', () => ({ ok: false, code: 'STATE_CONFLICT', recovery: 'refresh', message: 'no', stateVersion: { toJSON: () => other } })],
    ['a negative state version', () => ({ ok: false, code: 'STATE_CONFLICT', recovery: 'refresh', message: 'no', stateVersion: -1 })],
    ['a fractional state version', () => ({ ok: false, code: 'STATE_CONFLICT', recovery: 'refresh', message: 'no', stateVersion: 1.5 })],
    ['a string index', () => ({ ok: false, code: 'VALIDATION', recovery: 'none', message: [other, 'a', 'b'] })],
  ]) {
    const r = await refuse(make);
    assert.equal(r.status, 500, `${name}: ${r.text}`);
    assert.deepEqual(JSON.parse(r.text), { e: 'INTERNAL', m: 'The change may have been saved. Reload the page.', r: 'refresh' }, name);
    for (const value of [sid, other, hashSessionId(sid), 'appKey', 'hint-for-the-app', 'app-defined']) assert.ok(!r.text.includes(value), `${name}: ${r.text}`);
  }

  // A message array whose serialization differs from what was checked: a toJSON of the array, an element getter
  // that answers differently on a second read, an extra property.
  const withToJson = Object.assign([1, 'a', 'b'], { toJSON: () => [1, other.slice(0, 21), other.slice(21)] });
  const r1 = await refuse(() => ({ ok: false, code: 'VALIDATION', recovery: 'none', message: withToJson }));
  assert.equal(r1.status, 400, r1.text);
  assert.deepEqual(JSON.parse(r1.text).m, [1, 'a', 'b'], 'the checked arguments, not the array\'s toJSON');
  let reads = 0;
  const shifting = [1, 'a', 'b'];
  Object.defineProperty(shifting, 2, { enumerable: true, get: () => (reads++ === 0 ? 'b' : other) });
  // 2026-12-09 P0.2: RT3B-1-R2 refuses array elements defined by accessors.
  const r2 = await refuse(() => ({ ok: false, code: 'VALIDATION', recovery: 'none', message: shifting }));
  assert.ok(!r2.text.includes(other.slice(0, 12)), r2.text);
  assert.equal(r2.status, 500, r2.text);
  assert.deepEqual(JSON.parse(r2.text), { e: 'INTERNAL', m: 'Error interno.', r: 'retry', w: 1000 });
  assert.ok(reads <= 1, `expected at most one getter read, got ${reads}`);
  const r3 = await refuse(() => ({ ok: false, code: 'VALIDATION', recovery: 'none', message: Object.assign([1, 'a', 'b'], { appKey: other }) }));
  assert.equal(r3.status, 400, r3.text);
  assert.ok(!r3.text.includes('appKey') && !r3.text.includes(other.slice(0, 12)), r3.text);
});

test('NB2: a refusal quoting another request\'s valid bundled id or store key with no digits or capitals never leaves; other values keep their behaviour', async () => {
  const { refuse } = await refusingGateway();
  const id = lowercaseId();
  for (const quoted of [`no: ${id}`, `no:${id}.`, [0, 'x', id], `sess_${id}`]) {
    const r = await refuse(() => ({ ok: false, code: 'VALIDATION', recovery: 'none', message: quoted }));
    assert.equal(r.status, 500, `${JSON.stringify(quoted)}: ${r.text}`);
    assert.ok(!r.text.includes(id.slice(0, 12)), r.text);
  }
  // Controls: a 42-character lowercase run is not an id of a bundled store (the existing rule decides: it passes), and
  // a 32-character run with digits is still refused as before.
  const shorter = id.slice(0, 42);
  const kept = await refuse(() => ({ ok: false, code: 'VALIDATION', recovery: 'none', message: `no: ${shorter}` }));
  assert.equal(kept.status, 400, kept.text);
  assert.ok(kept.text.includes(shorter));
  const digits = await refuse(() => ({ ok: false, code: 'VALIDATION', recovery: 'none', message: `no: ${'ab12'.repeat(8)}` }));
  assert.equal(digits.status, 500, digits.text);
});

/* ── NB1 at the host: the identity gate's refusal with a custom limiter's wait ─────────────────────── */

const ISS = 'https://sso.example.test/realms/cover';
const BINDINGS = `
import { createMemoryEventStore } from '@luxel-framework/server';
import { contactOps } from './contacts.mjs';
export const sessionStore = globalThis[Symbol.for('luxel.test.kit.stores')].get(process.env.LUXEL_TEST_SESSION_BACKEND);
export const identityPrincipal = (claims) => ({ userId: 'kc-' + claims.sub, roles: ['user'] });
// A custom limiter that refuses, with the wait the test sets (any value a hand-written limiter may give).
export const rateLimiter = { kind: 'custom', shared: false, take: async () => ({ ok: false, retryAfterMs: globalThis[Symbol.for('luxel.test.cover.wait')] }) };
export const eventStore = createMemoryEventStore();
export const formatMoney = (cents) => String(cents);
export const scopes = { contact: async (_tx, session, ids) => contactOps.owned(session.userId, ids) };
`;

test('NB1: the identity refusal writer sends a custom limiter\'s wait only as a bounded integer (else the default), in the envelope and in Retry-After', async () => {
  const TMP = join(import.meta.dirname, '.tmp-cover-fix');
  mkdirSync(TMP, { recursive: true });
  const saved = Object.fromEntries(['LUXEL_VIEW_KEYS', 'LUXEL_GATEWAY_LOG', 'LUXEL_TEST_SESSION_BACKEND', 'LUXEL_ENV'].map((key) => [key, process.env[key]]));
  const keys = makeKeys();
  const jwks = await startJwksServer([jwk(keys.rsa.publicKey, 'rsa-1')]);
  const backend = await startMemorySessionBackend();
  closers.push(async () => {
    await jwks.close();
    await backend.close();
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    rmSync(TMP, { recursive: true, force: true });
  });
  process.env.LUXEL_VIEW_KEYS = `cfx:${Buffer.alloc(32, 5).toString('base64')}`;
  process.env.LUXEL_GATEWAY_LOG = '0';
  process.env.LUXEL_TEST_SESSION_BACKEND = backend.url;
  delete process.env.LUXEL_ENV;
  const app = mkdtempSync(join(TMP, 'app-'));
  cpSync(join(ROOT, 'tests', 'fixtures', 'screen-app'), app, { recursive: true });
  const configTs = join(app, 'luxel.config.ts');
  writeFileSync(configTs, readFileSync(configTs, 'utf8').replace("  home: '/dom/contacts',", `  home: '/dom/contacts',\n  identity: { mode: 'gateway-jwt', issuer: '${ISS}', audience: 'account', authorizedParty: 'luxel-cover', jwksUrl: '${jwks.url}' },`));
  writeFileSync(join(app, 'server', 'bindings.mjs'), BINDINGS);
  const run = spawnSync(process.execPath, [join(ROOT, 'packages', 'cli', 'dist', 'src', 'cli.js'), 'build'], { cwd: app, encoding: 'utf8' });
  assert.equal(run.status, 0, `${run.stdout}\n${run.stderr}`);
  const host = await startHost(join(app, 'luxel.config.json'), 0);
  closers.push(() => host.close());
  const origin = `http://127.0.0.1:${host.port}`;
  const ask = async (wait) => {
    globalThis[Symbol.for('luxel.test.cover.wait')] = wait;
    return send(origin, '/_luxel/m/contacts.0123456789ab.json', { headers: { Origin: origin, ...FETCH } });
  };
  // Control: a bounded integer wait is sent as it is.
  const longest = await ask(3_600_000);
  assert.equal(JSON.parse(longest.text).w, 3_600_000, 'control: the protocol\'s longest wait');
  const fine = await ask(3000);
  assert.equal(fine.status, 429, fine.text);
  assert.deepEqual(JSON.parse(fine.text), { e: 'RATE_LIMITED', m: 'Too many requests.', r: 'retry', w: 3000 });
  assert.equal(fine.headers['retry-after'], '3');
  const other = newSessionId();
  for (const wait of [{ toJSON: () => other }, other, `${other}`.slice(0, 10), -5, 1.5, Number.NaN, 2 ** 60, 3_600_001, { appKey: 1 }, [1000]]) {
    const r = await ask(wait);
    assert.equal(r.status, 429, `${String(wait)}: ${r.text}`);
    assert.deepEqual(JSON.parse(r.text), { e: 'RATE_LIMITED', m: 'Too many requests.', r: 'retry', w: 1000 }, String(wait));
    assert.equal(r.headers['retry-after'], '1', String(wait));
    assert.ok(!r.text.includes(other.slice(0, 10)) && !r.text.includes('appKey'), r.text);
  }
});
