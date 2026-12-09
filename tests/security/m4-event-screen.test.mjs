import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { Readable } from 'node:stream';
import { test } from 'node:test';
import { checkEventAnswer, encodeEventRequest, PROTOCOL_VERSION } from '@luxel-framework/protocol';
import { createAdapterFactory, createMemoryEventStore, defineEvent, defineLoad, eventRef, viewRef } from '@luxel-framework/server';
import { contactOps } from '../../packages/create-luxel/template/server/contacts.mjs';
import { eventStore as starterStore } from '../../packages/create-luxel/template/server/bindings.mjs';
import { createGateway, wireView } from '../../packages/gateway/dist/src/gateway.js';
import { addCredential, withRequest } from '../../packages/gateway/dist/src/support.js';
import { Context } from '../../packages/runtime/dist/src/core/context.js';

const cookieValue = 'fixture-session-cookie-value';
const cookie = `sid=${cookieValue}`;
const csrf = 'fixture-csrf-token';
const first = 'fixture.first-signature-segment';
const later = 'fixture.second-signature-segment';
const signature = first.split('.')[1];
const retry = { e: 'INTERNAL', m: 'Error interno.', r: 'retry', w: 1000 };
const refresh = { e: 'INTERNAL', m: 'The change may have been saved. Reload the page.', r: 'refresh' };
const principal = { userId: 'fixture-user' };
const eventName = 'save';
const viewId = 'screen';
const eventId = (n) => `event-fixture-${String(n).padStart(6, '0')}`;
const manifest = {
  vsa: PROTOCOL_VERSION, type: 'StaticManifest', manifestVersion: '1.0.0', viewId, title: 'Screen',
  requires: [], optional: [], trustDomain: 'self', dataClass: 'internal',
  zones: [
    { zoneId: 'amount', kind: 'money', label: 'Amount' },
    { zoneId: 'mode', kind: 'input', label: 'Mode', input: { inputType: 'text', maxLength: 32, required: true } },
    { zoneId: 'go', kind: 'action', label: 'Save', action: { event: eventName } },
  ],
  addresses: ['amount', 'mode', 'go'],
  events: [{ event: eventName, fields: [{ name: 'mode', type: 'text' }] }],
  texts: ['Refused: {0}', '{0}{1}'],
};

// Use the real gateway entry point without a listener. A credential in the request scope models
// the identity gate's verified token. Cookie mode leaves the credential set empty.
function transport(gateway, defaultToken) {
  function request(url, body, headers, token) {
    const req = Object.assign(Readable.from(body ? [Buffer.from(body)] : []), {
      url, method: body ? 'POST' : 'GET', socket: { remoteAddress: '127.0.0.1' },
      headers: {
        host: 'localhost', origin: 'http://localhost', cookie,
        'sec-fetch-site': 'same-origin', 'sec-fetch-mode': 'cors', 'sec-fetch-dest': 'empty', ...headers,
      },
    });
    return new Promise((resolve) => {
      const res = Object.assign(new EventEmitter(), {
        req, headersSent: false,
        writeHead(status, responseHeaders) {
          this.headersSent = true;
          this.status = status;
          this.headers = responseHeaders;
          return this;
        },
        end(payload) {
          resolve({ status: this.status, headers: this.headers, body: JSON.parse(String(payload)) });
          return this;
        },
      });
      assert.equal(withRequest(() => gateway.handle(req, res), { req, credentials: token ? [token] : [] }), true);
    });
  }

  return {
    async load(token = defaultToken) {
      const result = await request(`/_luxel/view/${viewId}`, undefined, {}, token);
      assert.equal(result.status, 200);
      return result.body;
    },
    send(state, id, mode, token = defaultToken) {
      return request('/_luxel/event', encodeEventRequest(manifest, { event: eventName, eventId: id, stateVersion: state.stateVersion, payload: { mode } }), {
        'content-type': 'application/json', 'x-csrf-token': csrf, avt: state.viewToken,
      }, token);
    },
  };
}

function setup({ rollback = true, token, staticForm = false, handwritten, onSignIn, store: providedStore, data: providedData, wireManifest = manifest } = {}) {
  let rows = [];
  const data = providedData ?? { add: (row) => rows.push(row), state: () => ({ version: 1 + rows.length, rows }) };
  const store = providedStore ?? createMemoryEventStore(rollback ? { snapshot: () => {
    const before = [...rows];
    return () => { rows = before; };
  } } : {});
  let calls = 0;
  let screens = 0;
  let signIns = 0;
  const logs = [];
  const screenTimes = [];
  let inWrite = false;
  const observedStore = {
    ...store,
    write: (scope, work, options) => store.write(scope, async (tx) => {
      inWrite = true;
      try {
        return await work(tx);
      } finally {
        inWrite = false;
      }
    }, options),
  };
  const { adapters: [adapter] } = createAdapterFactory({
    contract: { [viewId]: { subject: 'none',
      lockScope: 'view', zones: { amount: { kind: 'money', bind: 'amount' } }, messages: { refused: 0, joined: 1 },
      events: { [eventName]: { fields: [{ name: 'mode', type: 'text', input: 'text', maxLength: 32, required: true }], policy: { target: 'own', public: true } } },
    } },
    store: observedStore, manifest: () => wireManifest, isPublic: () => true, isStatic: () => staticForm,
    formatMoney: (amount) => amount === 2 ? signature : amount === 3 ? later.split('.')[1] : String(amount),
    definitions: [
      defineLoad(viewRef(viewId), async (ctx) => ctx.snapshot(data.state().version, { amount: 1 })),
      defineEvent(eventRef(viewId, eventName), async ({ mode }, ctx) => {
        calls += 1;
        data.add(mode);
        if (mode === 'plain') return ctx.reject('VALIDATION', ctx.message('refused', 'plain'));
        if (mode === 'cookie') return ctx.reject('VALIDATION', ctx.message('joined', cookieValue.slice(0, 12), cookieValue.slice(12)));
        if (mode === 'token') return ctx.reject('VALIDATION', signature);
        const result = ctx.set('amount', mode === 'signature' ? 2 : mode === 'later' ? 3 : 1);
        return mode === 'sign-in' || mode === 'signature' ? result.signIn(principal) : result;
      }, { lock: async () => data.state().version }),
    ],
  });
  const gateway = createGateway({
    views: [{
      ...adapter,
      handleEvent(session, event) {
        if (handwritten) {
          calls += 1;
          data.add(event.payload.mode);
          return handwritten(event);
        }
        if (!event.screen) return adapter.handleEvent(session, event);
        const observed = Object.create(event, { screen: { value: (result) => {
          screens += 1;
          assert.equal(inWrite, true, 'the screen runs inside store.write');
          const start = performance.now();
          const refused = event.screen(result);
          screenTimes.push(performance.now() - start);
          return refused;
        } } });
        return adapter.handleEvent(session, observed);
      },
    }],
    manifests: () => wireManifest,
    resolveSession: () => ({
      id: cookieValue, userId: principal.userId, csrfToken: csrf,
      ...(token ? { identity: { token, subject: principal.userId, claims: {} } } : {}),
    }),
    signIn: async () => { signIns += 1; onSignIn?.(); return 'sid=new; HttpOnly'; },
    ...(staticForm ? { staticViews: () => ({}) } : {}),
    viewKeys: [{ kid: 'test', secret: Buffer.alloc(32, 5) }],
    logger: (_level, name, fields) => logs.push({ name, ...fields }),
  });
  return {
    ...transport(gateway, token), store, logs, screenTimes, inWrite: () => inWrite,
    state: data.state, calls: () => calls, screens: () => screens, signIns: () => signIns,
  };
}

async function ordinary(app) {
  const state = await app.load();
  const result = await app.send(state, eventId(1), 'ordinary');
  assert.equal(result.status, 200);
  assert.deepEqual(app.state().rows, ['ordinary']);
  assert.equal(app.store.claims.size, 1);
}

// T8: run the same recovery and rollback assertions across the acceptance scenarios.
const recoveryByCase = { T1: retry, T2: refresh, T3: refresh, T4: retry, T5: refresh, T6: retry, T7: retry };
function assertScreened(caseId, result, before, after) {
  const expected = recoveryByCase[caseId];
  assert.equal(result.status, 500);
  assert.deepEqual(result.body, expected);
  if (expected.r === 'retry') {
    assert.ok(before);
    assert.deepEqual(after, before);
  }
}

const stateAndClaims = (app) => structuredClone({ state: app.state(), claims: app.store.claims });

for (const [caseId, label, options] of [
  ['T1', 'gateway-jwt session event (also T7)', { token: first }],
  ['T6', 'static form', { staticForm: true, token: first }],
  ['T7', 'cookie-mode session event', {}],
]) {
  test(`${caseId}: ${label} rolls back the app row and event claim on a protected rejection`, async () => {
    const app = setup(options);
    await ordinary(app);
    const plain = await app.send(await app.load(), eventId(2), 'plain');
    assert.equal(plain.status, 400);
    assert.deepEqual(plain.body, { e: 'VALIDATION', m: [0, 'plain'], r: 'none' });
    const before = stateAndClaims(app);
    const calls = app.calls();
    const screens = app.screens();
    assertScreened(caseId, await app.send(await app.load(), eventId(3), 'cookie'), before, stateAndClaims(app));
    assert.equal(app.screens(), screens + 1);
    assertScreened(caseId, await app.send(await app.load(), eventId(3), 'cookie'), before, stateAndClaims(app));
    assert.equal(app.calls(), calls + 2, 'the same event id runs the handler again');
  });
}

test('T2: without rollback, refresh drops the runtime pending id and reloads state', async (t) => {
  const app = setup({ rollback: false, token: first });
  await ordinary(app);
  const ids = [];
  const results = [];
  let loads = 0;
  const context = new Context(
    { id: 'screen', host: { textContent: '' }, viewId, renderer: 'render.dom' },
    {
      randomId: () => eventId(ids.length + 2), navigate: () => {},
      renderers: [{ capability: { name: 'render.dom', version: '1.0.0' }, available: () => true, create: () => ({ mount() {}, update() {}, unmount() {} }) }],
      transport: {
        fetchManifest: async () => manifest,
        fetchState: async () => {
          loads += 1;
          return { state: await app.load(), csrfToken: csrf };
        },
        sendEvent: async (_manifest, outgoing) => {
          ids.push(outgoing.eventId);
          const response = await app.send(outgoing, outgoing.eventId, outgoing.payload.mode);
          results.push(response);
          const decoded = checkEventAnswer(wireView(manifest), response.body, outgoing.eventId);
          assert.ok(decoded.ok);
          return decoded.value.error;
        },
      },
    },
  );
  t.after(() => context.unmount());
  await context.mount();
  assert.equal(context.phase, 'mounted');
  context.input('mode', 'cookie');
  await context.submit('go');
  assertScreened('T2', results[0]);
  assert.deepEqual(app.state().rows, ['ordinary', 'cookie']);
  assert.equal(app.store.claims.size, 1, 'the app write stayed, but the rejected transaction kept no claim');
  assert.ok(app.logs.some(({ name, committed }) => name === 'luxel.response.refused' && committed === 'possible'));
  assert.equal(loads, 2);
  await context.submit('go');
  assert.deepEqual(ids, [eventId(2), eventId(3)]);
});

test('T2: the existing credential guard requests refresh when the store cannot roll back the app write', async () => {
  const app = setup({ rollback: false, token: first });
  await ordinary(app);
  assertScreened('T2', await app.send(await app.load(), eventId(2), 'token'));
  assert.deepEqual(app.state().rows, ['ordinary', 'token']);
  assert.equal(app.store.claims.size, 1);
});

test('T3: a later credential can refuse a replay while the original answer and claim stay committed', async () => {
  const app = setup({ token: first });
  const state = await app.load();
  assert.equal((await app.send(state, eventId(1), 'later')).status, 200);
  const committed = stateAndClaims(app);
  assert.equal(committed.claims.size, 1);
  assert.deepEqual(committed.state.rows, ['later']);
  assertScreened('T3', await app.send(state, eventId(1), 'later', later));
  assert.deepEqual(stateAndClaims(app), committed);
  const replay = await app.send(state, eventId(1), 'later');
  assert.equal(replay.status, 200);
  assert.equal(replay.body[2].r, 1);
  assert.equal(app.calls(), 1);
});

test('T3: the existing stored-result guard also requests refresh for an older claim', async () => {
  const app = setup({ token: first });
  const state = await app.load();
  await ordinary(app);
  const replay = await app.send(state, eventId(1), 'ordinary');
  assert.equal(replay.status, 200);
  assert.equal(replay.body[2].r, 1);
  const [claim] = app.store.claims.values();
  claim.result.changes.push({ kind: 'set', path: 'amount', value: 'eyJhbGci.fixturePayload.fixtureSignature' });
  const committed = stateAndClaims(app);
  assertScreened('T3', await app.send(state, eventId(1), 'ordinary'));
  assert.deepEqual(stateAndClaims(app), committed);
  assert.equal(app.calls(), 1);
});

test('T4: a credential introduced by formatting is refused before commit and sign-in', async (t) => {
  const encodes = [];
  const addresses = [...manifest.addresses];
  addresses.map = (...args) => {
    encodes.push(app.inWrite());
    return Array.prototype.map.call(addresses, ...args);
  };
  const app = setup({ token: first, wireManifest: { ...manifest, addresses } });
  const before = stateAndClaims(app);
  const screened = await app.send(await app.load(), eventId(1), 'signature');
  assert.equal(app.signIns(), 0);
  assert.equal(screened.headers['Set-Cookie'], undefined);
  assertScreened('T4', screened, before, stateAndClaims(app));
  assert.deepEqual(encodes.splice(0), [true], 'the refused answer is encoded once, inside the transaction');
  const ok = await app.send(await app.load(), eventId(2), 'sign-in');
  assert.equal(ok.status, 200);
  assert.equal(app.signIns(), 1);
  assert.deepEqual(ok.headers['Set-Cookie'], ['sid=new; HttpOnly']);
  assert.deepEqual(app.state().rows, ['sign-in']);
  assert.equal(app.store.claims.size, 1);
  assert.deepEqual(encodes, [true, false], 'one additional wire encode for a committed answer');
  t.diagnostic(`In-transaction encode and scan of the ordinary unit-test answer took ${app.screenTimes[1].toFixed(3)} ms`);
});

for (const [caseId, rollback] of [['T4', true], ['T2', false]]) {
  test(`${caseId}: an encoding error in the screen aborts the claim with recovery set by rollback capability`, async () => {
    const addresses = [...manifest.addresses];
    const app = setup({ rollback, wireManifest: { ...manifest, addresses } });
    await ordinary(app);
    const before = stateAndClaims(app);
    addresses[0] = 'unknown';
    const response = await app.send(await app.load(), eventId(2), 'ordinary');
    assertScreened(caseId, response, before, stateAndClaims(app));
    assert.equal(app.calls(), 2);
    assert.equal(app.store.claims.size, 1);
    if (!rollback) assert.deepEqual(app.state().rows, ['ordinary', 'ordinary']);
  });
}

for (const staticForm of [false, true]) {
  test(`T5: a hand-written ${staticForm ? 'static form' : 'session'} adapter commits before send-time screening`, async (t) => {
    const app = setup({ staticForm, token: first, handwritten(event) {
      const { mode } = event.payload;
      if (mode === 'cookie') return { ok: false, code: 'VALIDATION', recovery: 'none', message: cookieValue };
      if (mode === 'malformed') return { ok: false, code: 'VALIDATION', recovery: 'invalid', message: 'plain' };
      return {
        ok: true, stateVersion: 2, replayed: false, signIn: principal,
        ops: [{ op: 'set', zoneId: 'amount', state: { text: mode === 'signature' ? signature : '1' } }],
        setCookies: mode === 'header' ? [`app=${signature}`, 'prefs=compact'] : [],
      };
    } });
    const modes = ['cookie', 'signature', 'header', 'malformed'];
    for (const [index, mode] of modes.entries()) {
      await t.test(mode, async () => {
        const signIns = app.signIns();
        const response = await app.send(await app.load(), eventId(index + 1), mode);
        assert.equal(app.calls(), index + 1);
        assert.equal(app.signIns(), signIns, 'a screened answer must not open a session');
        assertScreened('T5', response);
        assert.deepEqual(response.headers['Set-Cookie'], mode === 'header' ? ['prefs=compact'] : undefined);
      });
    }
    assert.deepEqual(app.state().rows, modes);
    assert.equal(app.screens(), 0);
    const signIns = app.signIns();
    assert.equal((await app.send(await app.load(), eventId(5), 'ordinary')).status, 200);
    assert.equal(app.signIns(), signIns + 1);
  });
}

test('T5: the last send-time scan also requests refresh if the scope changed during sign-in', async () => {
  const app = setup({
    // The credential enters the request scope after the first scan, before the final send.
    onSignIn: () => addCredential(first),
    handwritten: (event) => ({
      ok: true, stateVersion: 2, replayed: false, signIn: principal,
      ops: [{ op: 'set', zoneId: 'amount', state: { text: event.payload.mode === 'signature' ? signature : '1' } }],
    }),
  });
  assertScreened('T5', await app.send(await app.load(), eventId(1), 'signature'));
  assert.equal(app.signIns(), 1);
  assert.deepEqual(app.state().rows, ['signature']);
  assert.equal((await app.send(await app.load(), eventId(2), 'ordinary')).status, 200);
});

test('starter contacts and their version roll back with the starter event store', async () => {
  const app = setup({
    store: starterStore, token: first,
    data: {
      add: (name) => {
        if (name === 'token') contactOps.page(principal.userId, 1, 10).rows[0].name = 'edited';
        contactOps.add(principal.userId, { name, email: 'fixture@example.test', addedAt: '2026-12-07' });
      },
      state: () => {
        const { version, rows } = contactOps.page(principal.userId, 1, 10);
        return { version, rows: rows.map((row) => row.name) };
      },
    },
  });
  await ordinary(app);
  const before = stateAndClaims(app);
  assertScreened('T1', await app.send(await app.load(), eventId(2), 'token'), before, stateAndClaims(app));
  assert.equal(app.store.rollsBackOnThrow, true);
});
