// ADR-072 admission (0.3.1): the token accounting of a read's answer in parts. One token per pending value, from
// the key the caller gives (the gateway's `p:<session binding>`, never the `s:` key that admits requests); a
// missing token means "answer whole", never a refusal.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { admitParts } from '../src/parts.js';
import { createRateLimiter } from '../src/support.js';

/** A bucket that never refills, and records every take. */
const budget = (tokens: number) => {
  const source = {
    tokens,
    takes: [] as string[],
    take(key: string) {
      source.takes.push(key);
      if (source.tokens < 1) return { ok: false as const, retryAfterMs: 1000 };
      source.tokens -= 1;
      return { ok: true as const };
    },
  };
  return source;
};

test('admission: one token per pending value, all from the given bucket', async () => {
  const source = budget(8);
  assert.equal(await admitParts(source, 'p:abc', 3), true);
  assert.deepEqual(source.takes, ['p:abc', 'p:abc', 'p:abc']);
  assert.equal(source.tokens, 5);
});

test('admission: exactly enough tokens admits; one fewer does not', async () => {
  assert.equal(await admitParts(budget(4), 'p:abc', 4), true);
  const short = budget(3);
  assert.equal(await admitParts(short, 'p:abc', 4), false);
  assert.equal(short.takes.length, 4, 'it stops at the first missing token');
  assert.equal(short.tokens, 0, 'tokens taken before the missing one stay taken');
});

test('admission: an empty bucket is asked once and nothing more', async () => {
  const empty = budget(0);
  assert.equal(await admitParts(empty, 'p:abc', 8), false);
  assert.equal(empty.takes.length, 1);
});

test('admission: a limiter that answers later (a shared one) is awaited, one take at a time', async () => {
  let open = 0;
  let most = 0;
  let left = 2;
  const shared = {
    async take() {
      open += 1;
      most = Math.max(most, open);
      await new Promise((done) => setTimeout(done, 2));
      open -= 1;
      left -= 1;
      return { ok: left >= 0 };
    },
  };
  assert.equal(await admitParts(shared, 'p:abc', 2), true);
  assert.equal(await admitParts(shared, 'p:abc', 1), false);
  assert.equal(most, 1);
});

test('admission: a limiter that fails counts as missing tokens (the answer is whole, the read is not refused)', async () => {
  const thrower = {
    take(): { ok: boolean } {
      throw new Error('limiter down');
    },
  };
  assert.equal(await admitParts(thrower, 'p:abc', 2), false);
  const rejecter = { take: () => Promise.reject(new Error('limiter down')) };
  assert.equal(await admitParts(rejecter, 'p:abc', 2), false);
});

test("admission: with the gateway's own limiter, the parts key is a bucket of its own: spending it leaves the requests key whole", async () => {
  const limiter = createRateLimiter({ capacity: 5, refillPerSecond: 0.000001 });
  assert.equal(limiter.take('s:one').ok, true, 'the token of the request itself');
  assert.equal(await admitParts(limiter, 'p:one', 5), true, 'five pending values: the whole burst of the parts key');
  assert.equal(await admitParts(limiter, 'p:one', 1), false);
  for (let i = 0; i < 4; i += 1) assert.equal(limiter.take('s:one').ok, true, 'the requests key still holds its other four');
  assert.equal(limiter.take('s:one').ok, false);
  assert.equal(await admitParts(limiter, 'p:two', 5), true, 'another session has its own parts bucket');
  assert.equal(await admitParts(limiter, 'p:two', 6), false, 'more pending values than the burst never fit');
});
