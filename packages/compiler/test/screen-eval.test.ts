// Sprint 12.3 (ADR-061 §2): what crosses from the process that runs the screens to the build is
// JSON. A value of a view's props must arrive as the analyzer would have read it in one process.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ITEM_FIELD, itemField } from '../src/ir.js';
import { decode, encode } from '../src/screen-eval.js';

const across = (value: unknown) => decode(JSON.parse(JSON.stringify(encode(value))) as ReturnType<typeof encode>);

test('text, numbers, lists and plain objects cross unchanged', () => {
  const value = { a: 'x', b: [1, 2.5, true, null, ''], c: { d: { e: [] } } };
  assert.deepEqual(across(value), value);
});

test('an object of a class crosses as its own keys, with what its prototypes give behind them', () => {
  class Classes {
    ready = 'badge';
    get computed() {
      return 'never read by keys';
    }
  }
  const back = across(new Classes()) as Record<string, unknown>;
  assert.deepEqual(Object.keys(back), ['ready']);
  assert.equal(back['ready'], 'badge');
  // What a prototype gives can still be read, and is still not an own key.
  assert.equal(back['computed'], 'never read by keys');
  assert.equal(Object.hasOwn(back, 'computed'), false);
  const marked = across(Object.create({ $luxel: 'undefined', ready: 'badge' })) as Record<string, unknown>;
  assert.equal(marked['$luxel'], 'undefined', 'an inherited key named like the mark is a key');
  assert.equal(marked['ready'], 'badge');
  // The same for an own key that is not enumerable.
  const hidden = across(Object.defineProperty({ shown: 1 }, 'ready', { value: 'badge' })) as Record<string, unknown>;
  assert.deepEqual(Object.keys(hidden), ['shown']);
  assert.equal(hidden['ready'], 'badge');
});

test('a key named "__proto__", and one named like the mark, stay own keys', () => {
  const odd = JSON.parse('{"focus":"save","__proto__":null,"$luxel":"item-field","name":"x"}') as Record<string, unknown>;
  const back = across(odd) as Record<string, unknown>;
  assert.deepEqual(Object.keys(back).sort(), ['$luxel', '__proto__', 'focus', 'name']);
  assert.equal(Object.getPrototypeOf(back), Object.prototype);
  assert.equal(back['$luxel'], 'item-field', 'text that looks like a mark is still text');
});

test('an item field arrives as an item field; what is not JSON arrives as what it was', () => {
  const back = across({ param: itemField('id'), n: [Number.NaN, Number.POSITIVE_INFINITY, -0], u: undefined, f: () => 1, big: 10n }) as Record<string, unknown>;
  assert.equal((back['param'] as Record<symbol, unknown>)[ITEM_FIELD], 'id');
  assert.throws(() => String(back['param']), /item field "id" used in an expression/);
  assert.ok(Number.isNaN((back['n'] as number[])[0]));
  assert.equal((back['n'] as number[])[1], Number.POSITIVE_INFINITY);
  assert.ok(Object.hasOwn(back, 'u') && back['u'] === undefined);
  assert.equal(typeof back['f'], 'function');
  assert.equal(Object.prototype.toString.call(back['big']), '[object BigInt]');
});

test('a stand-in for server code arrives inert, with its label', () => {
  const standIn = Object.defineProperty(() => {}, Symbol.for('luxel.server-only'), { value: 'db (imported from a server module)' });
  const back = across({ value: standIn }) as { value: Record<symbol, unknown> };
  assert.equal(typeof back.value, 'function');
  assert.equal(back.value[Symbol.for('luxel.server-only')], 'db (imported from a server module)');
});

test('an object that contains itself does not hang the build', () => {
  const loop: Record<string, unknown> = {};
  loop['self'] = loop;
  assert.doesNotThrow(() => across(loop));
});
