// 0.2.0-beta.1, gate item B3, fix round 3 (ADR-065 §26): the response gate and the seal, with stubbed session hooks
// (no database). A session opened for a request is opened SEALED when the host gives `unsealSession`; the gate unseals
// it once, after the last store read of the response that delivers it and before its head, and never for a request it
// refuses. `false` from the store (it unsealed nothing) is the generic 503 with the session ended; any other outcome
// (true, a failure, no answer by the cutoff) sends the response, because a refusal there could leave a session that
// can be used. The stub's store models the seal: `usable(id)` is what any other reader would be given.
//
// The PostgreSQL store's side (the row, the lost replies, the undo that cannot reach the database) is in
// tests/sessions/pg-final-read-cutoff.test.mjs.
import assert from 'node:assert/strict';
import { createServer, request } from 'node:http';
import { after, before, test } from 'node:test';
import { createGateway, createMemoryReplayGuard, createRateLimiter, parseViewKeys } from '@luxel-framework/gateway';
import { PROTOCOL_VERSION } from '@luxel-framework/protocol';

const LIFETIME = 600;
const MARGIN = 200;
const TOLERANCE = 300;
const manifest = (viewId) => ({
  vsa: PROTOCOL_VERSION,
  type: 'StaticManifest',
  manifestVersion: '1.0.0',
  viewId,
  title: viewId,
  requires: [{ name: 'zone.text', version: '^1.0.0' }],
  optional: [],
  trustDomain: 'app',
  dataClass: 'internal',
  zones: [{ zoneId: 'result', kind: 'status' }],
  events: [],
  addresses: ['result'],
});

/** What the hooks saw, in order, and the model of the store: id -> { confirmed, sealedUntil, abandoned }. */
const fresh = () => ({
  order: [],
  starts: [],
  rows: new Map(),
  /** What the last store read (the check after the confirmation) answers: true, false, or 'never' (it stays out). */
  finalRead: true,
  /** What the unseal does: 'apply' | 'false' | 'lost' (applied, its answer lost) | 'fails' (not applied, it throws) | 'never' (applied, no answer). */
  unseal: 'apply',
  /** How many undo calls the store does not acknowledge (they never answer). */
  abandonsStuck: 0,
  lines: [],
});
const g = fresh();
const reset = () => Object.assign(g, fresh());
/** Whether any other reader is given the session now: confirmed, not sealed, not ended. */
const usable = (id) => {
  const row = g.rows.get(id);
  return Boolean(row) && row.confirmed && row.sealedUntil === null && !row.abandoned;
};
const hooks = (sealing) => ({
  views: [{ viewId: 'pub', public: true, load: async () => ({ stateVersion: 1, zones: { result: { text: 'hello' } } }), handleEvent: async () => ({ ok: true, stateVersion: 2, ops: [], replayed: false }) }],
  manifests: () => manifest('pub'),
  resolveSession: () => null,
  startSession: async (options) => {
    g.order.push('open');
    g.starts.push({ ...options });
    g.rows.set(options.id, { confirmed: false, sealedUntil: options.sealed === true ? options.pendingUntil : null, abandoned: false });
    return { session: { id: options.id, userId: null, csrfToken: `csrf-${options.id.slice(0, 8)}` }, setCookie: `sid=v-${options.id.slice(0, 6)}; Path=/; HttpOnly` };
  },
  endSession: async () => 'sid=; Max-Age=0',
  abandonSession: async (session) => {
    g.order.push('abandon');
    if (g.abandonsStuck > 0) {
      g.abandonsStuck -= 1;
      await new Promise(() => {});
    }
    g.rows.get(session.id).abandoned = true;
  },
  confirmSession: async (session) => {
    g.order.push('confirm');
    g.rows.get(session.id).confirmed = true;
    return true;
  },
  ...(sealing
    ? {
        unsealSession: async (session, bound) => {
          g.order.push('unseal');
          g.unsealBound = bound;
          if (g.unseal === 'false') return false;
          if (g.unseal === 'fails') throw new Error('the store is down');
          g.rows.get(session.id).sealedUntil = null;
          if (g.unseal === 'lost') throw new Error('the answer was lost');
          if (g.unseal === 'never') await new Promise(() => {});
          return true;
        },
      }
    : {}),
  openDelivery: { lifetimeMs: LIFETIME, marginMs: MARGIN },
  sessionLive: async (_req, _session, _tx, options) => {
    // Only the gate's last read (the one bounded by the cutoff) is the "final read" of this file.
    if (options?.timeoutMs === undefined) return true;
    g.order.push('final-read');
    if (g.finalRead === 'never') await new Promise(() => {});
    return g.finalRead;
  },
  sessionsFrozen: () => false,
  credentialNow: () => 'holds',
  viewKeys: parseViewKeys(`u1:${Buffer.alloc(32, 9).toString('base64')}`),
  viewTokenTtlMs: 900_000,
  buildId: (id) => `build-${id}`,
  rateLimiter: createRateLimiter({ capacity: 10_000, refillPerSecond: 10_000 }),
  sessionStartLimiter: createRateLimiter({ capacity: 10_000, refillPerSecond: 10_000 }),
  publicRateLimiter: createRateLimiter({ capacity: 10_000, refillPerSecond: 10_000 }),
  replayGuard: createMemoryReplayGuard(),
  logger: (level, message, fields) => g.lines.push({ level, message, ...fields }),
});

const servers = [];
let sealing;
let plain;
const listen = async (gateway) => {
  const server = createServer((req, res) => {
    const write = res.writeHead;
    res.writeHead = (...args) => {
      g.order.push('head');
      return write.apply(res, args);
    };
    if (!gateway.handle(req, res)) res.writeHead(599).end('not mine');
  });
  servers.push(server);
  await new Promise((done) => server.listen(0, '127.0.0.1', done));
  return `http://127.0.0.1:${server.address().port}`;
};
before(async () => {
  sealing = await listen(createGateway(hooks(true)));
  plain = await listen(createGateway(hooks(false)));
});
after(() => {
  for (const server of servers) {
    server.closeAllConnections();
    server.close();
  }
});

/** The state of the public view without a session: the gate opens a visitor session for the request. */
function state(origin) {
  const url = new URL(`${origin}/_luxel/view/pub`);
  const sentAt = Date.now();
  return new Promise((resolve, reject) => {
    const r = request({ host: url.hostname, port: url.port, path: url.pathname, method: 'GET', headers: { 'Sec-Fetch-Site': 'same-origin', 'Sec-Fetch-Mode': 'cors', 'Sec-Fetch-Dest': 'empty' }, agent: false }, (res) => {
      const chunks = [];
      res.on('data', (d) => chunks.push(d));
      res.on('end', () => resolve({ status: res.statusCode, text: Buffer.concat(chunks).toString('utf8'), cookies: [res.headers['set-cookie'] ?? []].flat(), took: Date.now() - sentAt }));
      res.on('error', reject);
    });
    r.on('error', reject);
    r.end();
  });
}

test('B3 seal (gate): a delivered session is opened sealed, unsealed once after the last store read and before the head, with the time left; until then no other reader is given it', async () => {
  reset();
  const ok = await state(sealing);
  assert.equal(ok.status, 200, ok.text);
  assert.equal(ok.cookies.length, 1, 'with its cookie');
  const [start] = g.starts;
  assert.ok(start.sealed === true && Number.isSafeInteger(start.pendingUntil), 'the open was asked sealed, with its deadline');
  assert.deepEqual(g.order, ['open', 'confirm', 'final-read', 'unseal', 'head'], 'open, confirm, the last read, the unseal, then the head');
  assert.ok(Number.isSafeInteger(g.unsealBound?.timeoutMs) && g.unsealBound.timeoutMs > 0 && g.unsealBound.timeoutMs <= LIFETIME, `the unseal carried the time left (${g.unsealBound?.timeoutMs})`);
  assert.equal(usable(start.id), true, 'the delivered session is an ordinary one');
});

test('B3 seal (gate): a request refused at its final read (answered no, or still out at the cutoff) is never unsealed: at the refusal no other reader is given the session, also when the undo was not acknowledged', async () => {
  for (const [name, finalRead, stuck, status] of [
    ['the final read refuses, the undo acknowledged', false, 0, 401],
    ['the final read is still out at the cutoff, the undo acknowledged', 'never', 0, 503],
    ['the final read is still out at the cutoff, the undo never acknowledged', 'never', 99, 503],
    ['the final read refuses, the undo never acknowledged', false, 99, 401],
  ]) {
    reset();
    Object.assign(g, { finalRead, abandonsStuck: stuck });
    const refused = await state(sealing);
    const id = g.starts[0].id;
    assert.equal(refused.status, status, `${name}: ${refused.text.slice(0, 80)}`);
    assert.deepEqual(refused.cookies, [], `${name}: no cookie`);
    assert.ok(!g.order.includes('unseal'), `${name}: the unseal was never sent (${g.order.join(', ')})`);
    assert.ok(g.order.includes('abandon'), `${name}: the undo was sent`);
    assert.equal(g.rows.get(id).confirmed, true, `${name}: control: the store had confirmed the session`);
    assert.equal(g.rows.get(id).abandoned, stuck === 0, `${name}: control: the undo ${stuck === 0 ? 'landed' : 'did not land'}`);
    assert.equal(usable(id), false, `${name}: at the refusal no other reader is given the session`);
    assert.ok(refused.took <= LIFETIME + MARGIN + TOLERANCE, `${name}: within the bounded undo (${refused.took} ms)`);
    // The deadline has passed for the request that opened it too.
    if (stuck > 0) assert.ok(Date.now() >= g.rows.get(id).sealedUntil, `${name}: and the sealed session is past its deadline`);
  }
});

test('B3 seal (gate): the store answers that it unsealed nothing: the generic 503, no cookie, the session still sealed and ended', async () => {
  reset();
  g.unseal = 'false';
  const refused = await state(sealing);
  const id = g.starts[0].id;
  assert.equal(refused.status, 503, refused.text.slice(0, 80));
  assert.deepEqual(refused.cookies, [], 'no cookie');
  assert.deepEqual(g.order, ['open', 'confirm', 'final-read', 'unseal', 'abandon', 'head'], 'refused after the unseal answered, the session ended before the refusal left');
  assert.equal(usable(id), false, 'no other reader is given the session');
});

test('B3 seal (gate): an unseal whose outcome is not known (its answer lost, a failure, no answer by the cutoff) sends the response; it is never a refusal that could leave a usable session', async () => {
  for (const [name, unseal, applied] of [
    ['applied, its answer lost', 'lost', true],
    ['failed, not applied', 'fails', false],
    ['applied, no answer by the cutoff', 'never', true],
  ]) {
    reset();
    g.unseal = unseal;
    const sent = await state(sealing);
    const id = g.starts[0].id;
    assert.equal(sent.status, 200, `${name}: ${sent.text.slice(0, 80)}`);
    assert.equal(sent.cookies.length, 1, `${name}: with its cookie`);
    assert.ok(!g.order.includes('abandon'), `${name}: the session is not ended (${g.order.join(', ')})`);
    assert.equal(g.order.filter((step) => step === 'unseal').length, 1, `${name}: the unseal was sent once`);
    assert.equal(usable(id), applied, `${name}: the session is ${applied ? 'the unsealed one' : 'still sealed (it ends at its deadline; nobody can use it)'}`);
    assert.ok(g.lines.some((line) => line.message === 'luxel.session.confirm' && line.reason === 'confirm-unacknowledged'), `${name}: reported`);
    if (unseal === 'never') assert.ok(sent.took >= LIFETIME - 100 && sent.took <= LIFETIME + TOLERANCE, `${name}: sent at the cutoff, not held longer (${sent.took} ms)`);
    else assert.ok(sent.took < LIFETIME, `${name}: sent at once (${sent.took} ms)`);
  }
});

test('B3 seal (gate) control: without unsealSession the open is not asked sealed and nothing is unsealed (stores without unseal are unchanged)', async () => {
  reset();
  const ok = await state(plain);
  assert.equal(ok.status, 200, ok.text);
  assert.equal(ok.cookies.length, 1);
  assert.equal(g.starts[0].sealed, undefined, 'the open was not asked sealed');
  assert.deepEqual(g.order, ['open', 'confirm', 'final-read', 'head']);
});
