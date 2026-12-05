// Sprint 13.5, S1 consolidation (ADR-065 §24, M-OPEN): the one open path. A session opened for a request is
// provisional (it ends by itself at its deadline, and only its request resolves it); it is confirmed (the store's
// confirm, awaited BEFORE anything of the response leaves: S1u) or closed (the store's abandon, awaited until it is
// acknowledged or the deadline has passed). The owner's decision set 7 (2026-12-04): the close is retried WITHIN A
// BOUND in every state (the deadline plus the clock margin); a session that may be confirmed and whose close was not
// acknowledged by then is reported as an orphan, and the answer of its request is not held any longer.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createSessionOpener } from '../src/session-open.js';
import { createDelegatedSessionStore, createMemorySessionStore, httpSessionDelegate, newSessionId, type SessionDelegate } from '../src/session-store.js';

const settle = (ms = 20) => new Promise((done) => setTimeout(done, ms));
/** Whether a promise has settled after a short wait. */
async function settled(promise: Promise<unknown>, ms = 60): Promise<boolean> {
  let done = false;
  void promise.then(
    () => (done = true),
    () => (done = true),
  );
  await settle(ms);
  return done;
}

test('M-OPEN close: an undo that fails is retried until the store acknowledges it; nothing is answered before', async () => {
  const clock = { now: 1_000_000 };
  let calls = 0;
  let acknowledged = false;
  const opener = createSessionOpener({ now: () => clock.now, lifetimeMs: 30_000, marginMs: 5_000 });
  const open = opener.begin({
    abandon: async () => {
      calls += 1;
      if (calls < 3) throw new Error('store down');
      acknowledged = true;
    },
    confirm: async () => true,
  });
  assert.equal(open.state, 'held');
  assert.equal(open.deadline, clock.now + 30_000, 'the deadline is chosen when the open begins (the host clock plus the delivery lifetime)');
  const outcome = await open.close('refused');
  assert.equal(outcome, 'acknowledged');
  assert.equal(calls, 3, 'two failures, then the acknowledgement');
  assert.ok(acknowledged);
  assert.equal(open.state, 'closed');
  assert.equal(await open.close('again'), 'acknowledged', 'a second close is the same closure');
  assert.equal(calls, 3, 'and calls the store no more');
});

test('M-OPEN close: a store that never acknowledges holds the closure until the deadline plus the margin, by the clock; not before', async () => {
  const clock = { now: 1_000_000 };
  let calls = 0;
  const opener = createSessionOpener({ now: () => clock.now, lifetimeMs: 30_000, marginMs: 5_000 });
  const open = opener.begin({
    abandon: async () => {
      calls += 1;
      throw new Error('store down');
    },
    confirm: async () => true,
  });
  const closing = open.close('refused');
  assert.equal(await settled(closing, 150), false, 'not closed while the store fails and the deadline has not passed');
  assert.ok(calls >= 2, 'the abandon is retried meanwhile');
  clock.now += 30_000;
  assert.equal(await settled(closing, 300), false, 'the deadline alone is not enough: the clock margin is waited too');
  clock.now += 5_000;
  assert.equal(await closing, 'expired', 'closed by time: the provisional session ended by itself');
});

test('M-OPEN close: a store call that never answers does not extend the wait', async () => {
  const clock = { now: 5_000 };
  const opener = createSessionOpener({ now: () => clock.now, lifetimeMs: 1_000, marginMs: 0 });
  const open = opener.begin({ abandon: () => new Promise(() => {}), confirm: async () => true });
  const closing = open.close('refused');
  assert.equal(await settled(closing, 100), false);
  clock.now += 1_000;
  assert.equal(await closing, 'expired');
});

test('M-OPEN confirm: the confirmation is retried, and one that keeps failing is an unknown outcome (no throw); a close after the confirmation was asked does nothing', async () => {
  const clock = { now: 9_000 };
  let confirms = 0;
  let abandons = 0;
  const opener = createSessionOpener({ now: () => clock.now, lifetimeMs: 30_000, marginMs: 0 });
  const hooks = (fail: number) => ({
    abandon: async () => {
      abandons += 1;
    },
    confirm: async () => {
      confirms += 1;
      if (confirms <= fail) throw new Error('store down');
      return true;
    },
  });
  const first = opener.begin(hooks(2));
  assert.equal(first.state, 'held');
  const asking = first.confirm();
  assert.equal(first.state, 'confirming', 'from the call on the confirmation is being asked');
  assert.equal(await asking, 'confirmed', 'confirmed on the third attempt');
  assert.equal(confirms, 3);
  assert.equal(first.state, 'confirmed');
  assert.equal(await first.close('late'), 'asked', 'an open whose confirmation was asked is not closed by close (only end undoes it)');
  assert.equal(abandons, 0);
  confirms = 0;
  const second = opener.begin(hooks(99));
  assert.equal(await second.confirm(), 'unknown', 'never answered: unknown (it may have been applied), not a rejection');
  assert.equal(confirms, 4, 'one attempt and three retries');
  assert.equal(second.state, 'confirming', 'never confirmed for whoever reads it');
  const closed = opener.begin(hooks(0));
  await closed.close('refused');
  const before = confirms;
  assert.equal(await closed.confirm(), 'unknown', 'a closed open is never confirmed');
  assert.equal(confirms, before, 'and the store is not asked');
});

test('M-OPEN confirm: the first confirmation is called in the turn of the call; a retry is not made once the credential no longer holds', async () => {
  const clock = { now: 9_000 };
  let confirms = 0;
  let asked = 0;
  let holds = true;
  const opener = createSessionOpener({ now: () => clock.now, lifetimeMs: 30_000, marginMs: 0 });
  const open = opener.begin({
    abandon: async () => {},
    confirm: async () => {
      confirms += 1;
      // The store fails, and the key set fails while it does.
      holds = false;
      throw new Error('store down');
    },
  });
  const confirming = open.confirm(() => {
    asked += 1;
    return holds;
  });
  assert.equal(confirms, 1, 'the first call is made synchronously (no await between the caller\'s check and the store)');
  assert.equal(asked, 0, 'the caller asked the credential itself for the first call');
  assert.equal(await confirming, 'unknown');
  assert.equal(confirms, 1, 'no second store call without a check that passed between them');
  assert.equal(asked, 1);
  // Control: while it holds, the retries go on.
  let again = 0;
  const other = opener.begin({
    abandon: async () => {},
    confirm: async () => {
      again += 1;
      if (again < 3) throw new Error('store down');
      return true;
    },
  });
  assert.equal(await other.confirm(() => true), 'confirmed');
  assert.equal(again, 3);
});

test('M-OPEN run: the ledger gets the open before the store is called; a refusal, a throw and a rejection close it before the outcome goes on; an admitted one is handed on, held', async () => {
  const order: string[] = [];
  const abandoned: string[] = [];
  const opener = createSessionOpener({ lifetimeMs: 30_000, marginMs: 0 });
  const hooks = {
    abandon: async (id: string) => {
      abandoned.push(id);
      order.push('abandon');
    },
    confirm: async () => true,
  };
  const refused = await opener.run(
    hooks,
    async (open) => {
      order.push('store');
      open.alsoClose('another-id-the-store-answered-with');
      return { ok: false as const, status: 401 as const };
    },
    () => order.push('ledger'),
  );
  assert.deepEqual(refused, { ok: false, status: 401 });
  assert.deepEqual(order, ['ledger', 'store', 'abandon', 'abandon'], 'the ledger first; the close (both ids) before the outcome');
  assert.ok(abandoned.includes('another-id-the-store-answered-with'), 'the id the store answered with is closed too');
  order.length = 0;
  await assert.rejects(
    opener.run(hooks, async () => {
      order.push('store');
      throw new Error('connection dropped');
    }),
    /connection dropped/,
  );
  assert.deepEqual(order, ['store', 'abandon'], 'a throw cannot skip the close, and the error goes on after it');
  order.length = 0;
  let handed: { state: string } | undefined;
  const admitted = await opener.run(hooks, async (open) => {
    handed = open;
    return { ok: true as const };
  });
  assert.deepEqual(admitted, { ok: true });
  assert.deepEqual(order, [], 'an admitted open is not closed here');
  assert.equal(handed?.state, 'held', 'it is handed on, still held');
});

test('M-OPEN stores (memory): a provisional session is live for its own request until its deadline and gone after it; confirm removes the deadline; an abandoned one is never confirmed', async () => {
  const clock = { now: 2_000_000 };
  const store = createMemorySessionStore({ map: new Map(), now: () => clock.now });
  const confirm = store.confirm as (id: string) => Promise<boolean>;
  const abandon = store.abandon as (id: string) => Promise<void>;
  const a = newSessionId();
  await store.rotate(null, { userId: 'u1' }, { id: a, pendingUntil: clock.now + 30_000 });
  assert.equal((await store.resolve(a, { provisional: true }))?.principal?.userId, 'u1', 'live while provisional, for the request that opened it');
  clock.now += 30_000;
  assert.equal(await store.resolve(a, { provisional: true }), null, 'gone at its deadline, without any call');
  assert.equal(await confirm(a), false, 'and it cannot be confirmed any more');
  const b = newSessionId();
  await store.createAnonymous({ id: b, pendingUntil: clock.now + 30_000 });
  assert.equal(await confirm(b), true);
  assert.equal(await confirm(b), true, 'confirmed stays confirmed (a retry whose first answer was lost)');
  clock.now += 60_000;
  assert.ok(await store.resolve(b), 'a confirmed session outlives the deadline');
  const c = newSessionId();
  await store.createAnonymous({ id: c, pendingUntil: clock.now + 30_000 });
  await abandon(c);
  assert.equal(await store.resolve(c), null);
  assert.equal(await confirm(c), false, 'an abandoned session is not confirmed');
  await assert.rejects(store.createAnonymous({ id: newSessionId(), pendingUntil: Number.NaN }), /invalid deadline/);
  // Control: an open without a deadline is an ordinary session.
  const d = (await store.createAnonymous()).id;
  clock.now += 60_000;
  assert.ok(await store.resolve(d), 'control: no deadline, no end by itself');
});

test('M-OPEN stores (delegated, HTTP delegate): the deadline travels with the open, the host refuses a provisional session past it, and confirm is the backend\'s', async () => {
  const clock = { now: 3_000_000 };
  const kept = new Map<string, { principal: { userId: string } | null; createdAt: number; expiresAt: number; pendingUntil?: number | null }>();
  const calls: string[] = [];
  const delegate: SessionDelegate = {
    open: async (key, session) => {
      calls.push('open');
      kept.set(key, session as never);
    },
    // A backend that keeps answering a provisional session after its deadline (it forgot): the host does not trust it.
    validate: async (key) => kept.get(key) ?? null,
    revoke: async (key) => void kept.delete(key),
    revokeUser: async () => 0,
    purge: async () => 0,
    confirm: async (key) => {
      calls.push('confirm');
      const session = kept.get(key);
      if (!session) return false;
      session.pendingUntil = null;
      return true;
    },
  };
  const store = createDelegatedSessionStore(delegate, { now: () => clock.now });
  const id = newSessionId();
  await store.createAnonymous({ id, pendingUntil: clock.now + 30_000 });
  assert.equal([...kept.values()][0]?.pendingUntil, clock.now + 30_000, 'the backend receives the deadline');
  assert.ok(await store.resolve(id, { provisional: true }));
  clock.now += 30_000;
  assert.equal(await store.resolve(id, { provisional: true }), null, 'past the deadline the host refuses it, whatever the backend answers');
  const other = newSessionId();
  await store.createAnonymous({ id: other, pendingUntil: clock.now + 30_000 });
  assert.equal(await (store.confirm as (i: string) => Promise<boolean>)(other), true);
  clock.now += 60_000;
  assert.ok(await store.resolve(other), 'confirmed: no deadline left');
  // A delegate without confirm cannot take a provisional open (and its store has no confirm: gateway-jwt refuses it).
  const { confirm: _confirm, ...without } = delegate;
  const plain = createDelegatedSessionStore(without, { now: () => clock.now });
  assert.equal(plain.confirm, undefined);
  await assert.rejects(plain.createAnonymous({ id: newSessionId(), pendingUntil: clock.now + 1 }), /needs a delegate with confirm/);
  // The HTTP delegate: the operation and its answer.
  const sent: { op: string; body: Record<string, unknown> }[] = [];
  const http = httpSessionDelegate({
    url: 'http://backend.internal/sessions',
    secret: 'test-secret-0123456789abcdef-0123456789abcdef',
    fetch: (async (url: unknown, init: { body: string }) => {
      const op = String(url).split('/').pop() as string;
      sent.push({ op, body: JSON.parse(init.body) as Record<string, unknown> });
      if (op === 'confirm') return new Response(JSON.stringify({ confirmed: true }), { status: 200 });
      if (op === 'validate') return new Response(JSON.stringify({ principal: null, createdAt: 1, expiresAt: 9e15, pendingUntil: 'soon' }), { status: 200 });
      return new Response('{}', { status: 200 });
    }) as never,
  });
  await http.open('k1', { principal: null, createdAt: 1, expiresAt: 2, pendingUntil: 77 } as never);
  assert.equal(sent.find((call) => call.op === 'open')?.body['pendingUntil'], 77);
  assert.equal(await (http.confirm as (k: string) => Promise<boolean>)('k1'), true);
  assert.deepEqual(sent.find((call) => call.op === 'confirm')?.body, { key: 'k1' });
  assert.equal(await http.validate('k1'), null, 'a deadline that is not a number is refused');
  assert.deepEqual(sent.find((call) => call.op === 'validate')?.body, { key: 'k1' }, 'validate asks for the key alone');
});

// S1t (blind review round 20): a confirmed session is not final. `end` is the undo in any state: the request was
// refused after the confirmation was asked, or its response did not complete.
/** Awaits a promise while holding the event loop (the undo of a session that may be confirmed uses timers that do not). */
async function held<T>(promise: Promise<T>, ms = 5_000): Promise<T> {
  const hold = setTimeout(() => {}, ms);
  try {
    return await promise;
  } finally {
    clearTimeout(hold);
  }
}

test('M-OPEN end (set 7, items 3 and 7): a session whose confirmation was asked is closed by the store\'s abandon, retried within a bound: acknowledged, or, when the deadline plus the margin passes first, reported as an orphan without its id; control: close leaves a confirmed session alone', async () => {
  const clock = { now: 1_000 };
  let abandons = 0;
  let down = true;
  const lines: string[] = [];
  const opener = createSessionOpener({ now: () => clock.now, lifetimeMs: 1_000, marginMs: 200, log: (level, message, fields) => void lines.push(`${level} ${message} ${JSON.stringify(fields ?? {})}`) });
  const hooks = {
    abandon: async () => {
      abandons += 1;
      if (down) throw new Error('store down');
    },
    confirm: async () => true,
  };
  // Acknowledged within the bound.
  const open = opener.begin(hooks);
  assert.equal(await open.confirm(), 'confirmed');
  assert.equal(await open.close('late'), 'asked', 'control: close does nothing to a confirmed session');
  assert.equal(abandons, 0);
  assert.equal(open.state, 'confirmed');
  const ending = open.end('credential-after-confirmation');
  assert.equal(open.state, 'closed', 'from the call on, the open is closed for whoever reads it');
  assert.equal(await settled(ending, 150), false, 'not answered while the store refuses the abandon and the bound has not passed');
  assert.ok(abandons >= 2, 'the abandon is retried');
  assert.ok(lines.some((line) => line.startsWith('error luxel.session.undo')), 'said in the log while it is not acknowledged');
  down = false;
  assert.equal(await held(ending), 'acknowledged');
  assert.equal(await open.end('again'), 'acknowledged', 'a second end is the same closure');
  assert.equal(await open.close('again'), 'acknowledged', 'and so is a close after it');
  const calls = abandons;
  await settle(80);
  assert.equal(abandons, calls, 'nothing more is asked of the store');
  assert.equal(await open.confirm(), 'confirmed', 'the confirmation already asked keeps its answer; no second call');
  assert.ok(!lines.some((line) => line.includes('luxel.session.orphan')), 'control: an acknowledged close reports no orphan');

  // Never acknowledged: the retries end at the deadline plus the margin, by the clock. The session is confirmed and
  // stays in the store: an orphan, reported once, and the caller's answer is not held any longer.
  down = true;
  const orphan = opener.begin(hooks);
  assert.equal(await orphan.confirm(), 'confirmed');
  const before = abandons;
  const second = orphan.end('credential-after-confirmation');
  assert.equal(await settled(second, 150), false, 'retried while the bound has not passed');
  clock.now += 1_000;
  assert.equal(await settled(second, 300), false, 'the clock margin is waited too');
  clock.now += 200;
  assert.equal(await held(second), 'unacknowledged', 'bounded: at the deadline plus the margin the wait ends');
  assert.ok(abandons - before >= 2, 'it was retried until then');
  const reported = lines.filter((line) => line.startsWith('error luxel.session.orphan'));
  assert.equal(reported.length, 1, 'the orphan is reported, once');
  assert.match(reported[0] as string, /^error luxel\.session\.orphan \{"reason":"[a-z-]+"\}$/);
  assert.ok(!lines.some((line) => line.includes(orphan.id) || line.includes(open.id)), 'no log line holds the id of a session');
  const after = abandons;
  await settle(120);
  assert.equal(abandons, after, 'no store call after the bound');
});

test('M-OPEN end (set 7): at the bound, a session the store ANSWERED gone has ended by itself (expired); one whose confirmation failed without an answer may be confirmed (unacknowledged: an orphan)', async () => {
  const clock = { now: 50_000 };
  const lines: string[] = [];
  const opener = createSessionOpener({ now: () => clock.now, lifetimeMs: 1_000, marginMs: 200, log: (level, message) => void lines.push(`${level} ${message}`) });
  // The store answered: not confirmed (the session was gone). It ends by itself, as a held one does.
  const gone = opener.begin({
    abandon: async () => {
      throw new Error('store down');
    },
    confirm: async () => false,
  });
  assert.equal(await gone.confirm(), 'gone');
  const first = gone.end('refused');
  assert.equal(await settled(first, 120), false);
  clock.now += 1_000;
  assert.equal(await settled(first, 300), false, 'the clock margin is waited too');
  clock.now += 200;
  assert.equal(await held(first), 'expired');
  assert.ok(!lines.includes('error luxel.session.orphan'), 'a session the store answered gone is no orphan');
  // The confirmation failed every time: its answer may have been lost, so the session may be confirmed.
  const unknown = opener.begin({
    abandon: async () => {
      throw new Error('store down');
    },
    confirm: async () => {
      throw new Error('answer lost');
    },
  });
  assert.equal(await unknown.confirm(), 'unknown');
  const second = unknown.end('refused');
  assert.equal(await settled(second, 120), false, 'retried while the bound has not passed');
  clock.now += 1_200;
  assert.equal(await held(second), 'unacknowledged', 'not taken for ended: it may be confirmed');
  assert.ok(lines.includes('error luxel.session.orphan'), 'reported');
});

test('M-OPEN end (S1t): no confirmation is sent once the session is being ended; an abandon call that never answers does not stop the retries; an id the store answered with is ended too', async () => {
  const clock = { now: 7_000 };
  let confirms = 0;
  const first = createSessionOpener({ now: () => clock.now, lifetimeMs: 30_000, marginMs: 0 }).begin({
    abandon: async () => {},
    confirm: async () => {
      confirms += 1;
      throw new Error('store down');
    },
  });
  const confirming = first.confirm();
  assert.equal(confirms, 1, 'the first confirmation left in the turn of the call');
  assert.equal(await first.end('outage-at-confirmation'), 'acknowledged');
  assert.equal(await confirming, 'unknown');
  await settle(120);
  assert.equal(confirms, 1, 'no retry of the confirmation after the end');
  // A call that never answers: the next one starts after the patience, and its acknowledgement counts.
  let calls = 0;
  const ended: string[] = [];
  const opener = createSessionOpener({ now: () => clock.now, lifetimeMs: 30_000, marginMs: 0, patienceMs: 40 });
  const second = opener.begin({
    abandon: (id) => {
      calls += 1;
      if (calls === 1) return new Promise(() => {});
      ended.push(id);
      return Promise.resolve();
    },
    confirm: async () => true,
  });
  second.alsoClose('another-id-the-store-answered-with');
  assert.equal(await second.confirm(), 'confirmed');
  assert.equal(await held(second.end('refused')), 'acknowledged');
  assert.deepEqual(ended.sort(), ['another-id-the-store-answered-with', second.id].sort(), 'both ids');
});

test('M-OPEN stores (S1t): abandon ends a CONFIRMED session in the memory store and in the delegated store (a delegate that follows the contract); a confirmation that arrives after it is refused', async () => {
  const clock = { now: 2_000_000 };
  const memory = createMemorySessionStore({ now: () => clock.now });
  const a = newSessionId();
  await memory.createAnonymous({ id: a, pendingUntil: clock.now + 30_000 });
  assert.equal(await memory.confirm?.(a), true);
  assert.ok(await memory.resolve(a), 'control: confirmed and live');
  await memory.abandon?.(a);
  assert.equal(await memory.resolve(a), null, 'memory: not live after the abandon');
  assert.equal(await memory.confirm?.(a), false, 'memory: a late confirmation does not bring it back');
  // Delegated: the backend's abandon ends the confirmed session.
  const rows = new Map<string, { confirmed: boolean; ended: boolean }>();
  const delegate: SessionDelegate = {
    open: async (key) => void rows.set(key, { confirmed: false, ended: false }),
    validate: async (key) => {
      const row = rows.get(key);
      return row && !row.ended ? { principal: null, createdAt: clock.now, expiresAt: clock.now + 3_600_000 } : null;
    },
    confirm: async (key) => {
      const row = rows.get(key);
      if (!row || row.ended) return false;
      row.confirmed = true;
      return true;
    },
    revoke: async (key) => void rows.delete(key),
    abandon: async (key) => {
      const row = rows.get(key) ?? { confirmed: false, ended: true };
      row.ended = true;
      rows.set(key, row);
    },
    revokeUser: async () => 0,
    purge: async () => 0,
    revocationEpoch: async () => 0,
  };
  const delegated = createDelegatedSessionStore(delegate, { now: () => clock.now });
  const b = newSessionId();
  await delegated.createAnonymous({ id: b, pendingUntil: clock.now + 30_000 });
  assert.equal(await delegated.confirm?.(b), true);
  assert.ok(await delegated.resolve(b), 'control: confirmed and live');
  await delegated.abandon?.(b);
  assert.equal(await delegated.resolve(b), null, 'delegated: not live after the abandon');
  assert.equal(await delegated.confirm?.(b), false, 'delegated: a late confirmation does not bring it back');
});

// S1u (blind review round 21): the confirmation is asked BEFORE anything of the response leaves, and it is awaited
// within a bound. Its outcome is one of three: confirmed, gone (the store said so) or unknown (anything else).
test('M-OPEN confirm (S1u): an answer that is neither true nor false is an unknown outcome, never "not confirmed": it is asked again, and an undo the store does not acknowledge is never taken for an expiry', async () => {
  const clock = { now: 20_000 };
  for (const ambiguous of [undefined, null, {}, 'yes', 1, { confirmed: true }]) {
    let confirms = 0;
    const open = createSessionOpener({ now: () => clock.now, lifetimeMs: 1_000, marginMs: 0 }).begin({
      abandon: async () => {
        throw new Error('store down');
      },
      // The store applied the confirmation and answered something else (an empty body, another shape).
      confirm: (async () => {
        confirms += 1;
        return ambiguous;
      }) as never,
    });
    assert.equal(await open.confirm(), 'unknown', `${JSON.stringify(ambiguous)}: unknown, not gone`);
    assert.equal(confirms, 4, `${JSON.stringify(ambiguous)}: asked again (a confirmation can be repeated)`);
    assert.notEqual(open.state, 'confirmed');
    const ending = open.end('unconfirmed');
    clock.now += 600_000;
    assert.equal(await held(ending), 'unacknowledged', `${JSON.stringify(ambiguous)}: at the bound the session is not taken for ended (it may be confirmed)`);
  }
});

test('M-OPEN confirm (S1u): a confirmation that does not settle within its bound is unknown at the bound; an answer that arrives later cannot make the open confirmed; its undo is the store\'s abandon, retried', async () => {
  const clock = { now: 30_000 };
  let answer: (confirmed: boolean) => void = () => {};
  let abandons = 0;
  let down = true;
  const lines: string[] = [];
  const open = createSessionOpener({ now: () => clock.now, lifetimeMs: 1_000, marginMs: 0, confirmWaitMs: 80, log: (level, message, fields) => void lines.push(`${level} ${message} ${String(fields?.['reason'] ?? '')}`) }).begin({
    abandon: async () => {
      abandons += 1;
      if (down) throw new Error('store down');
    },
    confirm: () =>
      new Promise<boolean>((resolve) => {
        answer = resolve;
      }),
  });
  const started = Date.now();
  const confirming = open.confirm();
  assert.equal(await settled(confirming, 40), false, 'awaited: nothing is answered while the store has not answered and the bound has not passed');
  assert.equal(await held(confirming), 'unknown', 'at the bound: unknown');
  assert.ok(Date.now() - started >= 75, 'not before the bound');
  assert.ok(lines.some((line) => line.startsWith('error luxel.session.confirm') && line.includes('confirm-unsettled')), 'said in the log');
  // The call still in flight answers now: applied by the store.
  answer(true);
  await settle(20);
  assert.equal(open.state, 'confirming', 'a late answer never makes the open confirmed');
  assert.equal(await open.confirm(), 'unknown', 'the answer given stands');
  const ending = open.end('unconfirmed');
  assert.equal(await settled(ending, 150), false, 'the store confirmed it late: the abandon is retried while the store refuses it');
  assert.ok(abandons >= 2);
  down = false;
  assert.equal(await held(ending), 'acknowledged');
  // Control: a confirmation that settles within the bound is confirmed.
  const quick = createSessionOpener({ confirmWaitMs: 80 }).begin({ abandon: async () => {}, confirm: async () => true });
  assert.equal(await quick.confirm(), 'confirmed');
  assert.equal(quick.state, 'confirmed');
  assert.throws(() => createSessionOpener({ confirmWaitMs: 0 }), /wait for a confirmation/);
});

test('M-OPEN confirm (S1u): "not confirmed" proves the session gone only when every earlier call answered; after a call that failed it is unknown (that call may still land)', async () => {
  const clock = { now: 40_000 };
  let confirms = 0;
  const open = createSessionOpener({ now: () => clock.now, lifetimeMs: 1_000, marginMs: 0 }).begin({
    abandon: async () => {
      throw new Error('store down');
    },
    confirm: async () => {
      confirms += 1;
      if (confirms === 1) throw new Error('answer lost');
      return false;
    },
  });
  assert.equal(await open.confirm(), 'unknown', 'a false after a lost answer is not proof');
  assert.equal(confirms, 2);
  const ending = open.end('unconfirmed');
  clock.now += 600_000;
  assert.equal(await held(ending), 'unacknowledged', 'not taken for ended at the bound: the lost call may have been applied');
  // Control: the first call answered false: gone, and the session has ended by itself at the bound.
  const gone = createSessionOpener({ now: () => clock.now, lifetimeMs: 1_000, marginMs: 0 }).begin({
    abandon: async () => {
      throw new Error('store down');
    },
    confirm: async () => false,
  });
  assert.equal(await gone.confirm(), 'gone');
  const second = gone.end('gone-at-confirmation');
  clock.now += 1_000;
  assert.equal(await held(second), 'expired');
});

test('M-OPEN confirm (S1u): a client that leaves while the store is asked (end) gets no confirmed open, whatever the store answers then', async () => {
  let answer: (confirmed: boolean) => void = () => {};
  const abandoned: string[] = [];
  const open = createSessionOpener({ confirmWaitMs: 5_000 }).begin({
    abandon: async (id) => void abandoned.push(id),
    confirm: () =>
      new Promise<boolean>((resolve) => {
        answer = resolve;
      }),
  });
  const confirming = open.confirm();
  const ending = open.end('incomplete');
  answer(true);
  assert.equal(await confirming, 'unknown', 'confirmed by the store, but the open is being ended: not confirmed for the caller');
  assert.equal(open.state, 'closed');
  assert.equal(await held(ending), 'acknowledged');
  assert.deepEqual(abandoned, [open.id]);
});

test('M-OPEN stores (S1u): a provisional session is resolved for the request that opened it and for no other, in the memory and the delegated store; once confirmed it is an ordinary session', async () => {
  const clock = { now: 6_000_000 };
  const memory = createMemorySessionStore({ map: new Map(), now: () => clock.now });
  const rows = new Map<string, { principal: { userId: string } | null; createdAt: number; expiresAt: number; pendingUntil?: number | null | string }>();
  const delegate: SessionDelegate = {
    open: async (key, session) => void rows.set(key, { ...(session as { principal: { userId: string } | null; createdAt: number; expiresAt: number; pendingUntil?: number }) }),
    // The contract: the backend answers a provisional session WITH its deadline until it is confirmed.
    validate: async (key) => (rows.get(key) as never) ?? null,
    confirm: async (key) => {
      const row = rows.get(key);
      if (!row) return false;
      row.pendingUntil = null;
      return true;
    },
    revoke: async (key) => void rows.delete(key),
    abandon: async (key) => void rows.delete(key),
    revokeUser: async () => 0,
    purge: async () => 0,
    revocationEpoch: async () => 0,
  };
  const delegated = createDelegatedSessionStore(delegate, { now: () => clock.now });
  for (const [name, store] of [
    ['memory', memory],
    ['delegated', delegated],
  ] as const) {
    const id = newSessionId();
    await store.rotate(null, { userId: 'u1' }, { id, pendingUntil: clock.now + 30_000 });
    assert.equal(await store.resolve(id), null, `${name}: a request that carries the id of a provisional session resolves nothing`);
    assert.equal(await store.resolve(id, {}), null, `${name}: nor with empty options`);
    assert.equal(await store.resolve(id, { provisional: false }), null, `${name}: nor with provisional: false`);
    assert.equal((await store.resolve(id, { provisional: true }))?.principal?.userId, 'u1', `${name}: the request that opened it resolves it`);
    assert.equal(await store.resolve(id), null, `${name}: asking for it did not change that`);
    assert.equal(await store.confirm?.(id), true);
    assert.equal((await store.resolve(id))?.principal?.userId, 'u1', `${name}: confirmed: an ordinary session`);
    assert.equal((await store.resolve(id, { provisional: true }))?.principal?.userId, 'u1', `${name}: and for its own request still`);
    // Control: an open without a deadline was never provisional.
    const plain = (await store.rotate(null, { userId: 'u2' })).id;
    assert.equal((await store.resolve(plain))?.principal?.userId, 'u2', `${name}: control`);
  }
  // Delegated: a deadline that is not a number is refused for everyone, the opening request included.
  const odd = newSessionId();
  await delegated.createAnonymous({ id: odd, pendingUntil: clock.now + 30_000 });
  for (const row of rows.values()) if (typeof row.pendingUntil === 'number') row.pendingUntil = 'soon';
  assert.equal(await delegated.resolve(odd, { provisional: true }), null);
});

test('M-OPEN stores (S1u): the delegated confirmation has two answers; any other reply of the backend is a failure of the call (unknown), in the HTTP delegate and in the store', async () => {
  const replies: { status: number; body: string }[] = [];
  const http = httpSessionDelegate({
    url: 'http://backend.internal/sessions',
    secret: 'test-secret-0123456789abcdef-0123456789abcdef',
    fetch: (async () => {
      const reply = replies.shift() as { status: number; body: string };
      return new Response(reply.status === 204 ? null : reply.body, { status: reply.status });
    }) as never,
  });
  const confirm = http.confirm as (key: string) => Promise<boolean>;
  replies.push({ status: 200, body: '{"confirmed":true}' });
  assert.equal(await confirm('k'), true);
  replies.push({ status: 200, body: '{"confirmed":false}' });
  assert.equal(await confirm('k'), false, 'the explicit answer, and only it, is "not confirmed"');
  for (const body of ['', '{}', 'null', '{"confirmed":"true"}', '{"confirmed":1}', '{"confirmed":null}', '{"ok":true}', '[]']) {
    replies.push({ status: 200, body });
    await assert.rejects(confirm('k'), /neither confirmed: true nor confirmed: false/, `2xx ${JSON.stringify(body)}: ambiguous`);
  }
  replies.push({ status: 204, body: '' });
  await assert.rejects(confirm('k'), /neither confirmed: true nor confirmed: false/, 'an empty 204');
  replies.push({ status: 500, body: '' });
  await assert.rejects(confirm('k'), /HTTP 500/);
  // The store over any delegate: a delegate that answers something else is not believed either.
  for (const answer of [undefined, null, 'true', 0, {}]) {
    const store = createDelegatedSessionStore({
      open: async () => {},
      validate: async () => null,
      revoke: async () => {},
      revokeUser: async () => 0,
      purge: async () => 0,
      confirm: (async () => answer) as never,
    });
    await assert.rejects((store.confirm as (id: string) => Promise<boolean>)(newSessionId()), /neither true nor false/, JSON.stringify(answer));
  }
});
