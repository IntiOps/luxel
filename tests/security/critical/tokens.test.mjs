// Sprint 11 (H-MUTATION): the view and form tokens, checked exactly (every reason, every bound, every
// claim inside the MAC), so that a change to view-token.ts is caught by a test.
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { test } from 'node:test';
import { MAC_BYTES, mintFormToken, mintViewToken, parseViewKeys, sessionBinding, verifyFormToken, verifyViewToken } from '../../../packages/gateway/dist/src/view-token.js';

const S1 = Buffer.alloc(32, 1).toString('base64');
const S2 = Buffer.alloc(32, 2).toString('base64');
const keys = parseViewKeys(`k1:${S1},k2:${S2}`);
const binding = sessionBinding('a'.repeat(43));
const NOW = 1_800_000_000_000;

test('parseViewKeys: format, length, ids, duplicates, order', () => {
  assert.throws(() => parseViewKeys(undefined), /LUXEL_VIEW_KEYS is not set/);
  assert.throws(() => parseViewKeys(''), /LUXEL_VIEW_KEYS is not set/);
  assert.throws(() => parseViewKeys(`:${S1}`), /invalid view key id ""/);
  assert.throws(() => parseViewKeys(S1), /invalid view key id/);
  assert.throws(() => parseViewKeys(`bad id:${S1}`), /invalid view key id "bad id"/);
  assert.throws(() => parseViewKeys(`${'x'.repeat(17)}:${S1}`), /invalid view key id/);
  assert.throws(() => parseViewKeys(`k:${Buffer.alloc(31, 1).toString('base64')}`), /view key "k" must be at least 32 bytes/);
  assert.equal(parseViewKeys(`k:${Buffer.alloc(32, 1).toString('base64')}`)[0].secret.length, 32);
  assert.throws(() => parseViewKeys(`k:${S1},k:${S2}`), /duplicate view key id/);
  const parsed = parseViewKeys(` k1 : ${S1} , k2:${S2}`);
  assert.deepEqual(parsed.map((k) => k.kid), ['k1', 'k2']);
  assert.deepEqual(parsed[0].secret, Buffer.alloc(32, 1));
  assert.equal(parseViewKeys(`${'x'.repeat(16)}:${S1}`)[0].kid, 'x'.repeat(16));
  assert.equal(parseViewKeys(`a-b_C9:${S1}`)[0].kid, 'a-b_C9');
});

test('sessionBinding: derived, fixed length, never the id', () => {
  const b = sessionBinding('session-1');
  assert.equal(b, createHash22('luxel-view-binding:session-1'));
  assert.equal(b.length, 22);
  assert.notEqual(sessionBinding('session-1'), sessionBinding('session-2'));
  assert.ok(!b.includes('session'));
});

function createHash22(s) {
  return require_('node:crypto').createHash('sha256').update(s).digest('base64url').slice(0, 22);
}
function require_(m) {
  return process.getBuiltinModule(m);
}

const claims = { viewId: 'contacts', buildId: 'abc.def', sessionBinding: binding, issuedAt: NOW - 1000, expiresAt: NOW + 60_000 };
const expected = { viewId: 'contacts', buildId: 'abc.def', sessionBinding: binding, now: NOW };

test('view token: exact format and MAC', () => {
  assert.equal(MAC_BYTES, 16);
  const token = mintViewToken(keys, claims);
  const [v, kid, iat, exp, mac] = token.split('.');
  assert.deepEqual([v, kid], ['v2', 'k1']);
  assert.equal(iat, Math.floor((NOW - 1000) / 1000).toString(36));
  assert.equal(exp, Math.floor((NOW + 60_000) / 1000).toString(36));
  const want = createHmac('sha256', Buffer.alloc(32, 1)).update(['v2', 'k1', 'contacts', 'abc.def', binding, iat, exp].join('|')).digest().subarray(0, 16).toString('base64url');
  assert.equal(mac, want);
  assert.equal(mac.length, 22);
  assert.throws(() => mintViewToken([], claims), /no view key configured/);
});

test('view token: verifies exactly, with every reason', () => {
  const token = mintViewToken(keys, claims);
  const ok = verifyViewToken(keys, token, expected);
  assert.deepEqual(ok, { ok: true, issuedAt: Math.floor((NOW - 1000) / 1000) * 1000, expiresAt: Math.floor((NOW + 60_000) / 1000) * 1000 });
  for (const change of [{ viewId: 'other' }, { buildId: 'abc.deg' }, { sessionBinding: sessionBinding('b') }]) assert.deepEqual(verifyViewToken(keys, token, { ...expected, ...change }), { ok: false, reason: 'bad-signature' }, JSON.stringify(change));
  assert.deepEqual(verifyViewToken(parseViewKeys(`k3:${S1}`), token, expected), { ok: false, reason: 'unknown-kid' });
  assert.deepEqual(verifyViewToken(parseViewKeys(`k1:${S2}`), token, expected), { ok: false, reason: 'bad-signature' });
  // Rotation: k2 signs, k1 still verifies; without k1 its tokens fail.
  const rotated = parseViewKeys(`k2:${S2},k1:${S1}`);
  assert.ok(mintViewToken(rotated, claims).startsWith('v2.k2.'));
  assert.equal(verifyViewToken(rotated, token, expected).ok, true);
  assert.equal(verifyViewToken(parseViewKeys(`k2:${S2}`), token, expected).reason, 'unknown-kid');
  // Expiry: valid while now < exp (second precision), expired at exp.
  const exp = Math.floor((NOW + 60_000) / 1000) * 1000;
  assert.equal(verifyViewToken(keys, token, { ...expected, now: exp - 1 }).ok, true);
  assert.deepEqual(verifyViewToken(keys, token, { ...expected, now: exp }), { ok: false, reason: 'expired' });
  assert.deepEqual(verifyViewToken(keys, token, { ...expected, now: exp + 1 }), { ok: false, reason: 'expired' });
  // Malformed: anything off the grammar.
  const [v, kid, iat, e, mac] = token.split('.');
  for (const bad of ['', 'x', `v1.${kid}.${iat}.${e}.${mac}`, `v2.${kid}.${iat}.${e}.${mac}x`, `v2.${kid}.${iat}.${e}.${mac.slice(1)}`, `v2.${kid}.${iat.toUpperCase()}Z.${e}.${mac}`, `v2..${iat}.${e}.${mac}`, `v2.${kid}.${iat}.${e}`, ` ${token}`, `${token} `, `v2.${'k'.repeat(17)}.${iat}.${e}.${mac}`, `v2.${kid}.${'1'.repeat(12)}.${e}.${mac}`]) assert.deepEqual(verifyViewToken(keys, bad, expected), { ok: false, reason: 'malformed' }, bad);
  assert.equal(v, 'v2');
  // A changed MAC character, a changed time: bad signature.
  const flip = (s, i) => s.slice(0, i) + (s[i] === 'A' ? 'B' : 'A') + s.slice(i + 1);
  assert.equal(verifyViewToken(keys, `v2.${kid}.${iat}.${e}.${flip(mac, 0)}`, expected).reason, 'bad-signature');
  assert.equal(verifyViewToken(keys, `v2.${kid}.${iat}.${e}.${flip(mac, 21)}`, expected).reason, 'bad-signature');
  assert.equal(verifyViewToken(keys, `v2.${kid}.${iat}.${(Number.parseInt(e, 36) + 1).toString(36)}.${mac}`, expected).reason, 'bad-signature');
  assert.equal(verifyViewToken(keys, `v2.${kid}.${(Number.parseInt(iat, 36) - 1).toString(36)}.${e}.${mac}`, expected).reason, 'bad-signature');
});

const form = { viewId: 'login', buildId: 'abc.def', nonce: 'N'.repeat(22), issuedAt: NOW - 1000, expiresAt: NOW + 120_000 };
const formExpected = { viewId: 'login', buildId: 'abc.def', now: NOW };

test('form token: exact format, MAC and nonce rules', () => {
  const token = mintFormToken(keys, form);
  const [f, kid, nonce, iat, exp, mac] = token.split('.');
  assert.deepEqual([f, kid, nonce], ['f1', 'k1', 'N'.repeat(22)]);
  const want = createHmac('sha256', Buffer.alloc(32, 1)).update(['f1', 'k1', 'login', 'abc.def', nonce, iat, exp].join('|')).digest().subarray(0, 16).toString('base64url');
  assert.equal(mac, want);
  assert.throws(() => mintFormToken([], form), /no view key configured/);
  for (const n of ['N'.repeat(21), 'N'.repeat(23), `${'N'.repeat(21)}=`, `${'N'.repeat(21)}.`]) assert.throws(() => mintFormToken(keys, { ...form, nonce: n }), /form token nonce/, n);
  assert.equal(mintFormToken(keys, { ...form, nonce: `${'a-_Z9'.repeat(4)}ab` }).split('.')[2], `${'a-_Z9'.repeat(4)}ab`);
});

test('form token: verifies exactly, with every reason', () => {
  const token = mintFormToken(keys, form);
  const exp = Math.floor((NOW + 120_000) / 1000) * 1000;
  assert.deepEqual(verifyFormToken(keys, token, formExpected), { ok: true, nonce: 'N'.repeat(22), expiresAt: exp });
  assert.deepEqual(verifyFormToken(keys, token, { ...formExpected, viewId: 'contacts' }), { ok: false, reason: 'bad-signature' });
  assert.deepEqual(verifyFormToken(keys, token, { ...formExpected, buildId: 'abc.deg' }), { ok: false, reason: 'bad-signature' });
  assert.deepEqual(verifyFormToken(parseViewKeys(`k9:${S1}`), token, formExpected), { ok: false, reason: 'unknown-kid' });
  assert.deepEqual(verifyFormToken(parseViewKeys(`k1:${S2}`), token, formExpected), { ok: false, reason: 'bad-signature' });
  assert.equal(verifyFormToken(keys, token, { ...formExpected, now: exp - 1 }).ok, true);
  assert.deepEqual(verifyFormToken(keys, token, { ...formExpected, now: exp }), { ok: false, reason: 'expired' });
  const [, kid, nonce, iat, e, mac] = token.split('.');
  for (const bad of ['', `f2.${kid}.${nonce}.${iat}.${e}.${mac}`, `f1.${kid}.${nonce}x.${iat}.${e}.${mac}`, `f1.${kid}.${nonce.slice(1)}.${iat}.${e}.${mac}`, `f1.${kid}.${nonce}.${iat}.${e}.${mac}x`, `f1.${kid}.${nonce}.${iat}.${e}`, mintViewToken(keys, claims), ` ${token}`]) assert.deepEqual(verifyFormToken(keys, bad, formExpected), { ok: false, reason: 'malformed' }, bad);
  // A view token is not a form token, and a form token is not a view token.
  assert.equal(verifyViewToken(keys, token, expected).reason, 'malformed');
  // Another nonce or time with the same MAC fails.
  assert.equal(verifyFormToken(keys, `f1.${kid}.${'M'.repeat(22)}.${iat}.${e}.${mac}`, formExpected).reason, 'bad-signature');
  assert.equal(verifyFormToken(keys, `f1.${kid}.${nonce}.${iat}.${(Number.parseInt(e, 36) + 9).toString(36)}.${mac}`, formExpected).reason, 'bad-signature');
});

test('tokens: a signed time beyond the safe integers is malformed, never accepted', () => {
  // Times are base36 seconds of at most 11 characters; "zzzzzzzzzzz" seconds overflow a safe
  // millisecond count. Even with a valid MAC (whoever holds the key), such a token is refused.
  const big = 'zzzzzzzzzzz';
  const small = Math.floor(NOW / 1000).toString(36);
  const viewMac = (iat, exp) => createHmac('sha256', Buffer.alloc(32, 1)).update(['v2', 'k1', 'contacts', 'abc.def', binding, iat, exp].join('|')).digest().subarray(0, 16).toString('base64url');
  assert.deepEqual(verifyViewToken(keys, `v2.k1.${small}.${big}.${viewMac(small, big)}`, expected), { ok: false, reason: 'malformed' });
  assert.deepEqual(verifyViewToken(keys, `v2.k1.${big}.${small}.${viewMac(big, small)}`, expected), { ok: false, reason: 'malformed' });
  const nonce = 'N'.repeat(22);
  const formMac = (iat, exp) => createHmac('sha256', Buffer.alloc(32, 1)).update(['f1', 'k1', 'login', 'abc.def', nonce, iat, exp].join('|')).digest().subarray(0, 16).toString('base64url');
  assert.deepEqual(verifyFormToken(keys, `f1.k1.${nonce}.${small}.${big}.${formMac(small, big)}`, formExpected), { ok: false, reason: 'malformed' });
});
