// Sprint 9 (ADR-043): keyedDelta turns what a page showed at `seen` into what is there now. Applied
// in order the way the browser's collection module applies them, the operations give exactly the
// new list, and they replace exactly the items whose rows are newer than `seen`.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { keyedDelta, type VersionedItem } from '../src/index.js';

type F = { v: number };
function apply(before: string[], fields: Map<string, number>, ops: ReturnType<typeof keyedDelta<F>>): { order: string[]; fields: Map<string, number> } {
  const order = [...before];
  const out = new Map(fields);
  const place = (key: string, after: string) => order.splice(after === '' ? 0 : order.indexOf(after) + 1, 0, key);
  for (const o of ops) {
    if (o.op === 'remove') {
      assert.ok(order.includes(o.key), 'remove a key the page has');
      order.splice(order.indexOf(o.key), 1);
      out.delete(o.key);
    } else if (o.op === 'insert') {
      assert.ok(!order.includes(o.key), 'insert a key the page does not have');
      assert.ok(o.after === '' || order.includes(o.after), 'after a key the page has');
      place(o.key, o.after);
      out.set(o.key, o.fields.v);
    } else if (o.op === 'move') {
      assert.ok(order.includes(o.key));
      order.splice(order.indexOf(o.key), 1);
      place(o.key, o.after);
    } else {
      assert.ok(order.includes(o.key), 'replace a key the page has');
      out.set(o.key, o.fields.v);
    }
  }
  return { order, fields: out };
}

test('keyedDelta: removals, corrections by key, inserts and moves give exactly the new list', () => {
  let seed = 7;
  const rnd = (n: number) => {
    seed = (seed * 1103515245 + 12345) % 2147483648;
    return seed % n;
  };
  for (let round = 0; round < 3000; round += 1) {
    const seen = 100;
    const pool = Array.from({ length: 12 }, (_, i) => `k${i}`);
    const before = pool.filter(() => rnd(2) === 0).sort(() => rnd(3) - 1);
    const shown = new Map(before.map((k) => [k, 1]));
    // Now: some kept (some corrected: version above seen, a new value), some removed, some new, reordered.
    const now: VersionedItem<F>[] = pool
      .filter(() => rnd(3) !== 0)
      .sort(() => rnd(3) - 1)
      .map((key) => {
        const corrected = !shown.has(key) || rnd(4) === 0;
        return { key, version: corrected ? seen + 1 + rnd(5) : seen - rnd(50), fields: { v: corrected ? 2 : 1 } };
      });
    const ops = keyedDelta(before, now, seen);
    const result = apply(before, shown, ops);
    assert.deepEqual(result.order, now.map((i) => i.key), `round ${round}`);
    for (const item of now) assert.equal(result.fields.get(item.key), item.fields.v, `value of ${item.key}`);
    const replaced = ops.filter((o) => o.op === 'item').map((o) => o.key).sort();
    assert.deepEqual(replaced, now.filter((i) => shown.has(i.key) && i.version > seen).map((i) => i.key).sort(), 'only newer rows are replaced');
  }
});

test('keyedDelta: nothing changed → no operation; a duplicate key is refused', () => {
  const items = ['a', 'b', 'c'].map((key) => ({ key, version: 5, fields: { v: 1 } }));
  assert.deepEqual(keyedDelta(['a', 'b', 'c'], items, 5), []);
  assert.throws(() => keyedDelta([], [items[0] as VersionedItem<F>, items[0] as VersionedItem<F>], 5), /duplicate key/);
});
