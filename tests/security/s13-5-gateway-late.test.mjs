// S1 review round 9 (gateway identity): the request's credential is asked right before an event ends its session,
// and before a static form spends its single-use token. Setup copied from critical/gateway.test.mjs (unchanged there).
import assert from 'node:assert/strict';
import { createServer, request } from 'node:http';
import { after, before, test } from 'node:test';
import { createGateway } from '../../packages/gateway/dist/src/gateway.js';
import { createMemoryReplayGuard, createRateLimiter } from '../../packages/gateway/dist/src/support.js';
import { mintViewToken, parseViewKeys, sessionBinding } from '../../packages/gateway/dist/src/view-token.js';
import { PROTOCOL_VERSION } from '../../packages/protocol/dist/src/index.js';

const keys = parseViewKeys(`g1:${Buffer.alloc(32, 4).toString('base64')}`);
const EID = 'UYxlmyqh64e3Hycwz5NSjA';
const zones = (extra) => [
  { zoneId: 'amount', kind: 'input', input: { inputType: 'text', maxLength: 16, required: true } },
  { zoneId: 'go', kind: 'action', action: { event: 'acct.pay' } },
  { zoneId: 'result', kind: 'status' },
  ...extra,
];
const manifest = (viewId, events, extraZones = []) => ({
  vsa: PROTOCOL_VERSION,
  type: 'StaticManifest',
  manifestVersion: '1.0.0',
  viewId,
  title: viewId,
  requires: [{ name: 'zone.text', version: '^1.0.0' }],
  optional: [],
  trustDomain: 'app',
  dataClass: 'internal',
  zones: zones(extraZones),
  events,
  addresses: ['amount', 'go', 'result', ...extraZones.map((z) => z.zoneId)],
});
const MANIFESTS = {
  acct: manifest('acct', [{ event: 'acct.pay', fields: [{ name: 'amount', type: 'text' }] }, { event: 'acct.look', fields: [{ name: 'amount', type: 'text' }], read: true }]),
  pub: manifest('pub', [{ event: 'acct.pay', fields: [{ name: 'amount', type: 'text' }] }]),
  login: manifest('login', [{ event: 'session.login', fields: [{ name: 'username', type: 'text' }, { name: 'password', type: 'text' }], read: true }], [
    { zoneId: 'username', kind: 'input', input: { inputType: 'text', maxLength: 64, required: true } },
    { zoneId: 'password', kind: 'input', input: { inputType: 'text', maxLength: 64, required: true } },
  ]),
};
const SESSIONS = {
  alice: { id: 'a'.repeat(43), userId: 'u-alice', csrfToken: 'csrf-alice-0123456789' },
  anon: { id: 'b'.repeat(43), userId: null, csrfToken: 'csrf-anon-0123456789' },
};
const calls = [];
let next = null;
let afterEvent = () => {};
const adapter = (viewId, extra = {}) => ({
  viewId,
  ...extra,
  async load(session) {
    return { stateVersion: 3, zones: { result: { text: `hello ${session.userId ?? 'nobody'}` } } };
  },
  async handleEvent(session, event) {
    calls.push({ viewId, session, event });
    afterEvent();
    if (next) {
      const r = next;
      next = null;
      return r;
    }
    return { ok: true, stateVersion: 4, ops: [{ op: 'set', zoneId: 'result', state: { text: 'done' } }], replayed: false };
  },
});
let clock = 1_800_000_000_000;
let server;
let origin;
let ended = [];
let live = true;
let frozen = false;
const gateway = createGateway({
  views: [adapter('acct'), adapter('pub', { public: true }), adapter('login', { public: true })],
  manifests: (id) => MANIFESTS[id],
  resolveSession: (cookie) => {
    const name = /sid=(\w+)/.exec(cookie ?? '')?.[1];
    return name ? (SESSIONS[name] ?? null) : null;
  },
  viewKeys: keys,
  viewTokenTtlMs: 900_000,
  buildId: (id) => `build-${id}`,
  maxEventBytes: 400,
  rateLimiter: createRateLimiter({ capacity: 1000, refillPerSecond: 1000 }),
  signIn: async () => 'sid=new; Path=/; HttpOnly',
  endSession: async (session) => {
    ended.push(session.id);
    return 'sid=; Max-Age=0';
  },
  sessionLive: async () => live,
  sessionsFrozen: () => frozen,
  staticViews: (id) => (id === 'login' ? { identity: 'username', accountLimit: 'refuse' } : undefined),
  formTokenTtlMs: 120_000,
  replayGuard: createMemoryReplayGuard(),
  publicRateLimiter: createRateLimiter({ capacity: 1000, refillPerSecond: 1000 }),
  logger: () => {},
  now: () => clock,
});

before(async () => {
  server = createServer((req, res) => {
    if (!gateway.handle(req, res)) res.writeHead(599).end('not mine');
  });
  await new Promise((d) => server.listen(0, '127.0.0.1', d));
  origin = `http://127.0.0.1:${server.address().port}`;
});
after(() => {
  server.closeAllConnections();
  server.close();
});

const meta = { 'Sec-Fetch-Site': 'same-origin', 'Sec-Fetch-Mode': 'cors', 'Sec-Fetch-Dest': 'empty' };
/** Raw HTTP (fetch would rewrite Sec-Fetch-* headers): exactly the headers given, null removes one. */
function call(path, { method = 'GET', headers = {}, body } = {}) {
  const h = { ...headers };
  for (const k of Object.keys(h)) if (h[k] === null) delete h[k];
  const url = new URL(`${origin}${path}`);
  return new Promise((resolve, reject) => {
    const r = request({ host: url.hostname, port: url.port, path: `${url.pathname}${url.search}`, method, headers: h }, (res) => {
      const chunks = [];
      res.on('data', (d) => chunks.push(d));
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8');
        let json = null;
        try {
          json = JSON.parse(text);
        } catch {}
        const headers = new Headers();
        for (const [k, v] of Object.entries(res.headers)) for (const x of [v].flat()) headers.append(k, String(x));
        resolve({ status: res.statusCode, json, text, headers });
      });
    });
    r.on('error', reject);
    if (body !== undefined) r.write(body);
    r.end();
  });
}
const state = (view, who) => call(`/_luxel/view/${view}`, { headers: { ...meta, ...(who ? { Cookie: `sid=${who}` } : {}) } });
const tokenFor = (session, view, issuedAt = clock) => mintViewToken(keys, { viewId: view, buildId: `build-${view}`, sessionBinding: sessionBinding(session.id), issuedAt, expiresAt: issuedAt + 900_000 });
function event(body, { who = 'alice', token, headers = {}, path = '/_luxel/event' } = {}) {
  const session = SESSIONS[who];
  return call(path, {
    method: 'POST',
    headers: { ...meta, Origin: origin, 'Content-Type': 'application/json', ...(session ? { Cookie: `sid=${who}`, 'X-CSRF-Token': session.csrfToken } : {}), Avt: token ?? (session ? tokenFor(session, body[1]) : 'x'.repeat(20)), ...headers },
    body: typeof body === 'string' ? body : JSON.stringify(body),
  });
}
const pay = (extra) => [PROTOCOL_VERSION, 'acct', 0, EID, 3, ['10'], ...(extra ?? [])];
/** A form token from the static view's state, then a sign-in event with it. */
let address = 0;
async function staticLogin({ username = 'demo', password = 'pw', headers = {}, token, body } = {}) {
  const from = `198.51.100.${(address++ % 250) + 1}`;
  const t = token ?? (await call('/_luxel/view/login', { headers: meta })).json.viewToken;
  return call('/_luxel/event', {
    method: 'POST',
    headers: { ...meta, Origin: origin, 'Content-Type': 'application/json', Avt: t, 'X-Forwarded-For': from, ...headers },
    body: JSON.stringify(body ?? [PROTOCOL_VERSION, 'login', 0, 0, [username, password]]),
  });
}

test('S1 review round 9: an event that ends its session asks the credential right before; one that stopped holding while the adapter ran ends nothing (401; 503 during an outage); control: it ends the session', async () => {
  try {
    for (const [isFrozen, status] of [[false, 401], [true, 503]]) {
      ended = [];
      live = true;
      frozen = false;
      afterEvent = () => {
        live = false; // the token expires (or a refresh fails) while the adapter commits
        frozen = isFrozen;
      };
      next = { ok: true, stateVersion: 1, ops: [], replayed: false, endSession: true };
      const r = await event(pay());
      assert.equal(r.status, status, `${isFrozen ? 'outage' : 'expired'}: ${r.text}`);
      assert.deepEqual(r.headers.getSetCookie(), [], 'no cookie cleared');
      assert.deepEqual(ended, [], 'no session ended');
    }
    ended = [];
    live = true;
    frozen = false;
    afterEvent = () => {};
    next = { ok: true, stateVersion: 1, ops: [], replayed: false, endSession: true };
    const control = await event(pay());
    assert.equal(control.status, 200, control.text);
    assert.deepEqual(ended, [SESSIONS.alice.id], 'control: the session ends');
  } finally {
    afterEvent = () => {};
    live = true;
    frozen = false;
  }
});

test('S1 review round 9: a static form refused on the identity check keeps its single-use token; control: the same token then works once', async () => {
  try {
    const t = (await call('/_luxel/view/login', { headers: meta })).json.viewToken;
    assert.equal(typeof t, 'string');
    live = false;
    const refused = await staticLogin({ token: t });
    assert.equal(refused.status, 401, refused.text);
    frozen = true;
    const outage = await staticLogin({ token: t });
    assert.equal(outage.status, 503, outage.text);
    live = true;
    frozen = false;
    const first = await staticLogin({ token: t });
    assert.equal(first.status, 200, `the token was not spent by the refusals: ${first.text}`);
    const again = await staticLogin({ token: t });
    assert.equal(again.status, 403, 'control: single use still holds');
  } finally {
    live = true;
    frozen = false;
  }
});
