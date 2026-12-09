// S1-A logsafe, review r1: refusal data checked as data (any request's protected value, split credentials, malformed
// fields), the clearing cookie kept by every replacement, startup failures by code, and an inventory of direct sinks.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { createGateway, createRateLimiter, hashSessionId, newSessionId, startFailure } from '@luxel-framework/gateway';
import { parseViewKeys } from '../../packages/gateway/dist/src/view-token.js';
import { PROTOCOL_VERSION } from '../../packages/protocol/dist/src/index.js';
import { send } from './hosts/identity-kit.mjs';

const ROOT = join(import.meta.dirname, '..', '..');
const FETCH = { 'Sec-Fetch-Site': 'same-origin', 'Sec-Fetch-Mode': 'cors', 'Sec-Fetch-Dest': 'empty' };
const CLEAR = '__Host-luxel_session=; Max-Age=0; Path=/; Secure; HttpOnly; SameSite=Strict';
const zones = [
  { zoneId: 'amount', kind: 'input', input: { inputType: 'text', maxLength: 64, required: true } },
  { zoneId: 'go', kind: 'action', action: { event: 'acct.pay' } },
  { zoneId: 'result', kind: 'status' },
];
const manifest = (viewId) => ({ vsa: PROTOCOL_VERSION, type: 'StaticManifest', manifestVersion: '1.0.0', viewId, title: viewId, requires: [{ name: 'zone.text', version: '^1.0.0' }], optional: [], trustDomain: 'app', dataClass: 'internal', zones, events: [{ event: 'acct.pay', fields: [{ name: 'amount', type: 'text' }], read: true }], addresses: zones.map((z) => z.zoneId), texts: ['{0}{1}', '{1}-{0}'] });
const closers = [];
after(async () => {
  for (const close of closers) await close();
});

async function serve(options) {
  const unlimited = () => createRateLimiter({ capacity: 100000, refillPerSecond: 100000 });
  const gateway = createGateway({
    views: options.views,
    manifests: (id) => manifest(id),
    viewKeys: parseViewKeys(`r1:${Buffer.alloc(32, 7).toString('base64')}`),
    rateLimiter: unlimited(),
    sessionStartLimiter: unlimited(),
    anonymousRateLimiter: unlimited(),
    publicRateLimiter: unlimited(),
    logger: () => {},
    ...options,
  });
  const server = createServer((req, res) => {
    if (!gateway.handle(req, res)) res.writeHead(404).end();
  });
  await new Promise((done) => server.listen(0, '127.0.0.1', done));
  closers.push(() => new Promise((done) => server.close(() => done())));
  return `http://127.0.0.1:${server.address().port}`;
}

test('blocker 1: a refusal is checked on its own data, not on framework enums, and any replacement keeps the clearing cookie', async () => {
  let frozen = false;
  const origin = await serve({
    views: [{ viewId: 'login', public: true, load: async () => ({ stateVersion: 1, zones: {} }), handleEvent: async () => ({ ok: true, stateVersion: 1, ops: [] }) }],
    resolveSession: async () => null,
    staticViews: (id) => (id === 'login' ? {} : undefined),
    sessionLive: async () => !frozen,
    sessionsFrozen: () => frozen,
    clearingCookie: () => CLEAR,
  });
  const post = async (cookie) => {
    frozen = false;
    const form = JSON.parse((await send(origin, '/_luxel/view/login', { headers: FETCH })).text).viewToken;
    frozen = true;
    return send(origin, '/_luxel/event', { method: 'POST', headers: { ...FETCH, Origin: origin, 'Content-Type': 'application/json', Avt: form, Cookie: cookie }, body: JSON.stringify([PROTOCOL_VERSION, 'login', 0, 1, ['x']]) });
  };
  // A cookie whose value is the refusal's code: the code is an enum, the 503 and its clearing cookie stand.
  const coded = await post('other=INTERNAL');
  assert.equal(coded.status, 503, coded.text);
  assert.deepEqual(coded.headers['set-cookie'], [CLEAR]);
  // A cookie whose value is in the framework's text: replaced by the generic 500, which still clears the cookie.
  const worded = await post('other=disponible');
  assert.equal(worded.status, 500, worded.text);
  assert.deepEqual(worded.headers['set-cookie'], [CLEAR]);
  assert.ok(!worded.text.includes('disponible'));
});

test('blocker 3 and security major 1: a refusal quoting any request\'s id or key, a short id, a credential split over arguments, or malformed fields never leaves', async () => {
  let sid = 'k7';
  let refusal;
  const reached = [];
  const origin = await serve({
    views: [{
      viewId: 'pub',
      public: true,
      load: async () => ({ stateVersion: 1, zones: { result: { text: 'hello' } } }),
      handleEvent: async () => {
        reached.push(refusal);
        return { ok: false, code: 'VALIDATION', recovery: 'none', message: refusal };
      },
    }],
    resolveSession: async (cookie) => (cookie?.includes('s=') ? { id: sid, userId: null, csrfToken: 'csrf-token-of-the-test' } : null),
  });
  const refuse = async (message, extra = {}) => {
    refusal = message;
    const state = await send(origin, '/_luxel/view/pub', { headers: { ...FETCH, Cookie: 's=1' } });
    const headers = { ...FETCH, Origin: origin, 'Content-Type': 'application/json', Avt: JSON.parse(state.text).viewToken, 'X-CSRF-Token': 'csrf-token-of-the-test', Cookie: 's=1' };
    const r = await send(origin, '/_luxel/event', { method: 'POST', headers, body: JSON.stringify([PROTOCOL_VERSION, 'pub', 0, 1, ['x']]) });
    assert.equal(reached.at(-1), message, 'the adapter refusal ran');
    return { ...r, ...extra };
  };
  const control = await refuse('Saldo insuficiente.');
  assert.equal(control.status, 400, 'control: an ordinary refusal is sent');
  assert.match(control.text, /Saldo insuficiente/);
  assert.equal((await refuse([1, 'a', 'b'])).status, 400, 'control: a compiled message whose arguments are plain');
  const other = newSessionId();
  for (const quoted of [`no: ${other}`, `no: ${hashSessionId(other)}`, 'no: k7', `no: ${hashSessionId('k7')}`, [0, other.slice(0, 21), other.slice(21)], [1, other.slice(21), other.slice(0, 21)], { hint: 'x' }, ['x', 'y']]) {
    const r = await refuse(quoted);
    assert.equal(r.status, 500, `${JSON.stringify(quoted)}: ${r.text}`);
    assert.ok(!r.text.includes(other.slice(0, 12)) && !r.text.includes(other.slice(21, 33)) && !r.text.includes('hint'), r.text);
  }
  sid = newSessionId();
  for (const [half, next] of [[sid.slice(0, 20), sid.slice(20)], [hashSessionId(sid).slice(0, 20), hashSessionId(sid).slice(20)]]) assert.equal((await refuse([0, half, next])).status, 500, 'this request\'s id or key, composed');
});

test('blocker 2: luxel-host --check and the `luxel dev` host report a failure by code and reference, never its message or stack', () => {
  const canary = `CnyR1${newSessionId()}`;
  const dir = mkdtempSync(join(tmpdir(), 'luxel-r1-'));
  writeFileSync(join(dir, 'luxel.config.json'), JSON.stringify({ bindings: 'b.mjs', views: {}, variants: {}, routes: [{ path: `/https://x.test/?t=${canary}` }] }));
  const run = spawnSync(process.execPath, [join(ROOT, 'packages', 'gateway', 'dist', 'src', 'cli.js'), join(dir, 'luxel.config.json'), '--check'], { encoding: 'utf8' });
  assert.equal(run.status, 1, run.stderr);
  assert.match(run.stderr, /^luxel-host: not starting: LUXEL-S011 \(config-invalid\); see docs\/guide\/reference\/start-up-codes\.md\n$/);
  assert.equal(startFailure(Object.assign(new Error(canary), { code: canary })).includes(canary.slice(5, 17)), false);
  assert.match(startFailure(Object.assign(new Error(canary), { code: 'LUXEL-M001' })), /^LUXEL-M001 \(streamed-pages-need-stage-S1-B\); see docs\/guide\/reference\/start-up-codes\.md$/);
});

test('security major 3: every direct write to stdout or stderr in the framework\'s runtime sources is inventoried (a new one fails here)', () => {
  // 2026-12-07, provenance v3.1 design §1 and §1b: the Node-only bootstrap shares the coded
  // refusal sink with the host CLI, and the successful check and serving lines include the level.
  const inventory = {
    'gateway/src/cli.ts': 2, // Usage and the shared coded startup refusal.
    'gateway/src/host-cli.ts': 3, // Check success, serving announcement, and graceful shutdown signal.
    'gateway/src/log.ts': 2, // Allowlisted JSON log to stdout (info) and stderr (other levels).
    'cli/src/dev.ts': 1, // Default sink for development status lines.
  };
  const found = {};
  for (const pkg of ['gateway', 'cli']) {
    for (const file of readdirSync(join(ROOT, 'packages', pkg, 'src'), { recursive: true })) {
      if (!file.endsWith('.ts') || (pkg === 'cli' && !file.startsWith('dev'))) continue;
      const writes = readFileSync(join(ROOT, 'packages', pkg, 'src', file), 'utf8').match(/console\.\w+\(|process\.std(?:out|err)\.write\(/g)?.length;
      if (writes) found[`${pkg}/src/${file}`] = writes;
    }
  }
  assert.deepEqual(found, inventory);
});
