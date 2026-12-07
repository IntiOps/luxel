import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { IncomingMessage, ServerResponse } from 'node:http';
import { Socket } from 'node:net';
import { test } from 'node:test';
import { setImmediate as nextTurn } from 'node:timers/promises';
import { createGateway, hashSessionId, newSessionId, parseViewKeys } from '@luxel-framework/gateway';
import { createPgSessionStore } from '@luxel-framework/postgres';

test('the gate refuses a known unseal failure before the cutoff with the rollback reply still pending', { timeout: 2_000 }, async (t) => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 1_900_000_000_000 });
  const deliveryMs = 150;
  const noRows = { rows: [], rowCount: 0 };
  let cancelledAt;
  let rollbackQueued = false;
  let rollbackReplied = false;
  let failedRelease;
  const connection = {
    async query(sql) {
      if (/^(SELECT pg_advisory_|CREATE TABLE|SELECT set_config)/.test(sql) || sql === 'BEGIN') return noRows;
      if (sql.startsWith('UPDATE luxel_session SET sealed_until = NULL, unused_until = NULL')) {
        await new Promise((resolve) => setTimeout(resolve, 75));
        cancelledAt = Date.now();
        throw Object.assign(new Error('canceling statement due to statement timeout'), { code: '57014' });
      }
      if (sql === 'ROLLBACK') {
        rollbackQueued = true;
        await new Promise((resolve) => setTimeout(resolve, deliveryMs));
        rollbackReplied = true;
        return noRows;
      }
      assert.fail(`unexpected checkout query: ${sql}`);
    },
    release(error) {
      if (error) failedRelease = { error, rollbackQueued, rollbackReplied };
    },
  };
  const store = createPgSessionStore({ pool: { connect: async () => connection } });
  const gateway = createGateway({
    views: [],
    manifests: () => undefined,
    resolveSession: () => null,
    viewKeys: parseViewKeys(`test:${Buffer.alloc(32, 1).toString('base64')}`),
    openDelivery: { lifetimeMs: deliveryMs },
    confirmSession: async () => true,
    sessionLive: async () => true,
    unsealSession: (session, options) => store.unseal(session.id, options),
  });
  const req = new IncomingMessage(new Socket());
  const res = new ServerResponse(req);
  let writtenAt;
  const writeHead = res.writeHead;
  res.writeHead = (...args) => {
    writtenAt = Date.now();
    return writeHead.apply(res, args);
  };
  const openedAt = Date.now();
  const session = { id: newSessionId(), userId: null, csrfToken: '' };
  gateway.holdOpen(req, res, { session, setCookie: `sid=${session.id}; Path=/; HttpOnly`, undo: async () => {} });
  res.writeHead(200).end('held page');

  await nextTurn();
  t.mock.timers.tick(75);
  await nextTurn();
  t.mock.timers.tick(75);
  await gateway.headPassed(req);

  assert.equal(cancelledAt - openedAt, 75, 'SQLSTATE 57014 arrived before the delivery cutoff');
  const hasCookie = res.hasHeader('Set-Cookie');
  assert.equal(res.statusCode, 503, `response at ${writtenAt - openedAt} ms, Set-Cookie present: ${hasCookie}`);
  assert.equal(hasCookie, false, 'the refusal has no cookie');
  assert.ok(writtenAt < openedAt + deliveryMs, 'the refusal was written before the delivery cutoff');
  assert.ok(failedRelease?.error instanceof Error, 'the failed checkout was released with an error');
  assert.equal(failedRelease.rollbackQueued, true, 'the rollback was queued before release');
  assert.equal(failedRelease.rollbackReplied, false, 'release did not wait for the rollback reply');
});

test('a timed-out unseal stays rolled back when its connection is reused', { timeout: 2_000 }, async () => {
  const id = newSessionId();
  const now = 1_900_000_000_000;
  let row = {
    id_hash: hashSessionId(id), user_id: null, created_at: now, expires_at: now + 60_000,
    pending_until: null, sealed_until: now + 10_000, unused_until: now + 20_000,
  };
  let transaction;
  let unsealIssued = false;
  const releases = [];
  const noRows = { rows: [], rowCount: 0 };
  const read = (sql, values, visible) => {
    assert.equal(values[0], row.id_hash);
    return visible.sealed_until === null || sql.endsWith('OR sealed_until > $2)')
      ? { rows: [visible], rowCount: 1 }
      : noRows;
  };
  const connection = {
    async query(sql, values) {
      if (/^(SELECT pg_advisory_|CREATE TABLE|SELECT set_config)/.test(sql)) return noRows;
      // PostgreSQL treats BEGIN in an open transaction as a warning and leaves the transaction in place.
      if (sql === 'BEGIN') transaction ??= { ...row };
      else if (sql === 'COMMIT') {
        row = transaction;
        transaction = undefined;
      } else if (sql === 'ROLLBACK') {
        transaction = undefined;
        // The server processed the rollback, but its reply is lost too.
        return new Promise(() => {});
      } else if (sql.startsWith('UPDATE luxel_session SET sealed_until = NULL, unused_until = NULL')) {
        unsealIssued = true;
        Object.assign(transaction, { sealed_until: null, unused_until: null });
        return new Promise(() => {});
      } else if (sql.startsWith('SELECT * FROM luxel_session')) return read(sql, values, transaction);
      else assert.fail(`unexpected checkout query: ${sql}`);
      return noRows;
    },
    release(error) {
      // Record the disposal request for the assertion, but always leave the connection available for reuse.
      releases.push({ error, inTransaction: transaction !== undefined });
    },
  };
  const store = createPgSessionStore({
    pool: { connect: async () => connection, query: async (sql, values) => read(sql, values, row) },
    now: () => now,
  });
  // Warm the store so the fault is in the transaction itself. The pool always reuses its single connection.
  assert.equal(await store.resolve(id), null, 'the confirmed session starts sealed');
  assert.equal(await store.unseal(id, { timeoutMs: 100 }), false, 'no COMMIT was sent for the unseal');
  assert.ok(unsealIssued, 'the unseal was staged before its reply was lost');
  const failedCheckout = releases.at(-1);
  assert.ok(failedCheckout.error instanceof Error, 'the failed checkout was released with an error');
  assert.ok(await store.resolve(id, { provisional: true, timeoutMs: 500 }), 'a later bounded read can commit');
  assert.equal(await store.resolve(id), null, 'reusing the connection did not commit the timed-out unseal');
  assert.equal(failedCheckout.inTransaction, false, 'the rollback was queued before release');
  assert.equal(row.unused_until, now + 20_000, 'the unused mark was rolled back too');
});

const adr = readFileSync(new URL('../../docs/adr/ADR-065-gateway-jwt-identity.md', import.meta.url), 'utf8');
const gaps = readFileSync(new URL('../../GAPS.md', import.meta.url), 'utf8');
const notCovered = adr.split('**What is not covered.**')[1]?.split('\n\n')[0] ?? '';
const gap = gaps.split('\n').find((line) => line.includes('B3 fix round 3, open')) ?? '';
for (const [label, section] of [['ADR-065 §26', notCovered], ['GAPS B3 round 3', gap]]) {
  test(`${label} covers both other exits after an acknowledged unseal`, () => {
    assert.match(section, /client\s+leaves before the write/, 'covers a client leaving before delivery');
    assert.match(section, /head (?:has already |has )?left past the gate/, 'covers a head that bypassed the gate');
  });
}
