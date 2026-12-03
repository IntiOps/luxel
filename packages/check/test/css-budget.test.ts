// Sprint 12.1 (ADR-059): the inline-CSS budget the compiler and luxel-host share.
import assert from 'node:assert/strict';
import { brotliCompressSync, constants } from 'node:zlib';
import { test } from 'node:test';
import { DEFAULT_INLINE_BUDGET, fitsInline, inlineBudget, inlineSize } from '../src/css-budget.js';

const br = (s: string) => brotliCompressSync(Buffer.from(s), { params: { [constants.BROTLI_PARAM_QUALITY]: 11 } }).length;
const CSS = `${Array.from({ length: 400 }, (_, i) => `.c${i}{color:#${(i * 7919).toString(16).padStart(6, '0').slice(0, 6)};margin:${i % 9}px}`).join('\n')}\n`;

test('inlineBudget: the default, luxel.config, then the environment', () => {
  assert.deepEqual(inlineBudget(undefined, {}), { ...DEFAULT_INLINE_BUDGET });
  assert.deepEqual(inlineBudget({ inlineLimit: 8192, inlineMeasure: 'brotli' }, {}), { limit: 8192, measure: 'brotli' });
  assert.deepEqual(inlineBudget({ inlineLimit: 8192, inlineMeasure: 'brotli' }, { LUXEL_CSS_INLINE_LIMIT: '4096', LUXEL_CSS_INLINE_MEASURE: 'raw' }), { limit: 4096, measure: 'raw' });
  assert.deepEqual(inlineBudget({ inlineLimit: 100 }, { LUXEL_CSS_INLINE_LIMIT: '' }), { limit: 100, measure: DEFAULT_INLINE_BUDGET.measure }, 'an empty variable is unset');
});

test('inlineBudget: a limit that is not a byte count, or an unknown measure, is refused', () => {
  for (const bad of [{ inlineLimit: -1 }, { inlineLimit: 1.5 }, { inlineLimit: 2_000_000 }]) assert.throws(() => inlineBudget(bad, {}), /inlineLimit/);
  assert.throws(() => inlineBudget({ inlineMeasure: 'gzip' as 'raw' }, {}), /inlineMeasure/);
  assert.throws(() => inlineBudget(undefined, { LUXEL_CSS_INLINE_LIMIT: 'lots' }), /inlineLimit/);
});

test('inlineSize: raw counts UTF-8 bytes, brotli the quality-11 compressed size; fitsInline compares with the limit inclusively', () => {
  assert.equal(inlineSize('a{content:"é"}', 'raw'), Buffer.byteLength('a{content:"é"}'));
  assert.equal(inlineSize(CSS, 'brotli'), br(CSS));
  assert.equal(inlineSize(Buffer.from(CSS), 'brotli'), br(CSS), 'a buffer counts the same');
  assert.ok(inlineSize(CSS, 'brotli') < inlineSize(CSS, 'raw'));
  const size = inlineSize(CSS, 'brotli');
  assert.equal(fitsInline(CSS, { limit: size, measure: 'brotli' }), true);
  assert.equal(fitsInline(CSS, { limit: size - 1, measure: 'brotli' }), false);
  assert.equal(fitsInline(CSS, { limit: size, measure: 'raw' }), false, 'the same limit in raw bytes does not fit');
});
