import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { closeSync, mkdtempSync, openSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import { createRateLimiter, securityHeaders } from '../src/support.js';
import { mintViewToken, parseViewKeys, sessionBinding, verifyViewToken } from '../src/view-token.js';

const key = (kid: string) => `${kid}:${randomBytes(32).toString('base64')}`;

test('luxel-host refuses a signing key before checking view keys or reading the app', (t) => {
  const cli = fileURLToPath(new URL('../src/cli.js', import.meta.url));
  const dir = mkdtempSync(join(tmpdir(), 'luxel-host-signing-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const run = (env: NodeJS.ProcessEnv) => {
    const stderr = join(dir, 'stderr');
    const err = openSync(stderr, 'w');
    try {
      const child = spawnSync(process.execPath, [cli, 'unused-config.json'], { stdio: ['ignore', 'ignore', err], env });
      assert.ifError(child.error);
      return { status: child.status, stderr: readFileSync(stderr, 'utf8') };
    } finally {
      closeSync(err);
    }
  };
  const control = run({});
  assert.equal(control.status, 1, control.stderr);
  assert.match(control.stderr, /LUXEL-S005 \(view-keys-invalid\)/);
  const canary = 'signing-key-canary';
  for (const value of [canary, '']) {
    const refused = run({ LUXEL_SIGNING_KEY: value });
    assert.equal(refused.status, 1, refused.stderr);
    assert.match(refused.stderr, /LUXEL-S007 \(signing-key-in-host-env\); see /);
    assert.doesNotMatch(refused.stderr, /signing-key-canary|LUXEL-S005/);
  }
});

test('parseViewKeys: format, minimum length, duplicates', () => {
  assert.equal(parseViewKeys(`${key('k2')},${key('k1')}`).length, 2);
  assert.throws(() => parseViewKeys(undefined));
  assert.throws(() => parseViewKeys(`k1:${randomBytes(16).toString('base64')}`), /at least 32 bytes/);
  assert.throws(() => parseViewKeys(`bad.kid:${randomBytes(32).toString('base64')}`), /invalid view key id/);
  const spec = key('k1');
  assert.throws(() => parseViewKeys(`${spec},${spec}`), /duplicate/);
});

test('view token v2: round trip, tampering, wrong view / build / session, expiry, size', () => {
  const keys = parseViewKeys(key('k1'));
  const binding = sessionBinding('session-a');
  const claims = { viewId: 'transfer', buildId: 'b1', sessionBinding: binding, issuedAt: 1_000_000, expiresAt: 2_000_000 };
  const token = mintViewToken(keys, claims);
  const expected = { viewId: 'transfer', buildId: 'b1', sessionBinding: binding, now: 1_500_000 };
  const ok = verifyViewToken(keys, token, expected);
  assert.ok(ok.ok && ok.expiresAt === 2_000_000 && ok.issuedAt === 1_000_000);
  assert.match(token, /^v2\.k1\.[0-9a-z]+\.[0-9a-z]+\.[A-Za-z0-9_-]{22}$/, 'format v2, 128-bit MAC');
  assert.ok(token.length <= 50, `compact: ${token.length} characters`);

  const [v, kid, iat, exp, mac] = token.split('.');
  const later = (Number.parseInt(exp ?? '0', 36) + 86_400).toString(36);
  assert.deepEqual(verifyViewToken(keys, `${v}.${kid}.${iat}.${later}.${mac}`, expected), { ok: false, reason: 'bad-signature' }, 'extended expiry');
  assert.deepEqual(verifyViewToken(keys, `${v}.${kid}.${iat}.${exp}.${mac?.slice(0, -2)}xx`, expected), { ok: false, reason: 'bad-signature' });
  assert.deepEqual(verifyViewToken(keys, 'garbage', expected), { ok: false, reason: 'malformed' });
  assert.deepEqual(verifyViewToken(keys, `v1.${kid}.${iat}.${exp}.${mac}`, expected), { ok: false, reason: 'malformed' }, 'v1 tokens are not accepted');
  // View, build and session are inside the MAC: a mismatch is a bad signature.
  assert.deepEqual(verifyViewToken(keys, token, { ...expected, viewId: 'other' }), { ok: false, reason: 'bad-signature' });
  assert.deepEqual(verifyViewToken(keys, token, { ...expected, buildId: 'b2' }), { ok: false, reason: 'bad-signature' });
  assert.deepEqual(verifyViewToken(keys, token, { ...expected, sessionBinding: sessionBinding('session-b') }), { ok: false, reason: 'bad-signature' });
  assert.deepEqual(verifyViewToken(keys, token, { ...expected, now: 2_000_000 }), { ok: false, reason: 'expired' });
});

test('view token v2: rotation keeps old tokens valid until their key is removed', () => {
  const k1 = key('k1');
  const k2 = key('k2');
  const old = parseViewKeys(k1);
  const rotated = parseViewKeys(`${k2},${k1}`);
  const binding = sessionBinding('s');
  const claims = { viewId: 'transfer', buildId: 'b', sessionBinding: binding, issuedAt: 0, expiresAt: 10_000 };
  const oldToken = mintViewToken(old, claims);
  const expected = { viewId: 'transfer', buildId: 'b', sessionBinding: binding, now: 1 };
  assert.ok(verifyViewToken(rotated, oldToken, expected).ok, 'old kid still verifies');
  assert.ok(mintViewToken(rotated, claims).startsWith('v2.k2.'), 'new tokens use the first key');
  assert.deepEqual(verifyViewToken(parseViewKeys(k2), oldToken, expected), { ok: false, reason: 'unknown-kid' });
});

test('rate limiter: burst then refill', () => {
  const limiter = createRateLimiter({ capacity: 3, refillPerSecond: 1 });
  const t0 = 1_000_000;
  assert.ok(limiter.take('x', t0).ok);
  assert.ok(limiter.take('x', t0).ok);
  assert.ok(limiter.take('x', t0).ok);
  const denied = limiter.take('x', t0);
  assert.ok(!denied.ok && denied.retryAfterMs > 0);
  assert.ok(limiter.take('x', t0 + 1000).ok, 'one token after a second');
  assert.ok(limiter.take('y', t0).ok, 'buckets are per key');
});

test('security headers: CSP per decision 13', () => {
  const hash = `sha256-${randomBytes(32).toString('base64')}`;
  const h = securityHeaders(hash);
  const csp = h['Content-Security-Policy'] ?? '';
  assert.match(csp, new RegExp(`script-src '${hash.replace(/[+/=]/g, '\\$&')}'(;|$)`));
  assert.match(csp, /require-trusted-types-for 'script'/);
  assert.match(csp, /trusted-types 'none'/);
  assert.match(csp, /frame-ancestors 'none'/);
  assert.equal(h['X-Content-Type-Options'], 'nosniff');
  assert.ok(h['Referrer-Policy'] && h['Permissions-Policy']);
  assert.throws(() => securityHeaders("'unsafe-inline'"));
});

