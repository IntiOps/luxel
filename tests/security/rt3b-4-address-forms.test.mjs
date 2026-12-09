import assert from 'node:assert/strict';
import { generateKeyPairSync } from 'node:crypto';
import { appendFileSync, copyFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { buildProject, formatText, writeBuild } from '@luxel-framework/compiler';
import { bundleRuntime } from '../../packages/runtime/build.mjs';
import { startInMemoryHost } from '../helpers/in-memory-host.mjs';
import { classicApp } from '../helpers/template-app.mjs';
import { jwk, signJwt } from './hosts/identity-kit.mjs';

const ISSUER = 'https://sso.example.test/realms/rt';
const JWKS = `${ISSUER}/jwks`;
const PROXY = '127.0.0.1';
const BUDGET = 20;
const forwardedFor = (address) => ({ 'X-Forwarded-For': address });

test('RT3B-4: an anonymous burst leaves the signed-in client’s identity budget intact', async (t) => {
  const env = { LUXEL_ENV: 'test', LUXEL_VIEW_KEYS: `rt:${Buffer.alloc(32, 9).toString('base64')}`, LUXEL_TRUST_PROXY: PROXY, LUXEL_GATEWAY_LOG: '0' };
  const previous = Object.fromEntries(Object.keys(env).map((name) => [name, process.env[name]]));
  Object.assign(process.env, env);
  t.after(() => {
    for (const [name, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  });

  const app = classicApp({ build: false });
  t.after(app.remove);
  const runtime = join(app.dir, 'runtime');
  mkdirSync(runtime);
  copyFileSync(new URL('../../packages/runtime/package.json', import.meta.url), join(runtime, 'package.json'));
  await bundleRuntime({ outDir: join(runtime, 'dist') });
  const source = join(app.dir, 'luxel.config.ts');
  writeFileSync(source, readFileSync(source, 'utf8').replace('  variants: {', `
    runtime: ${JSON.stringify(runtime)},
    identity: { mode: 'gateway-jwt', issuer: '${ISSUER}', audience: 'account', jwksUrl: '${JWKS}' },
    variants: {`));
  appendFileSync(join(app.dir, 'server', 'bindings.mjs'), `
    import { createRateLimiter } from '@luxel-framework/gateway';
    export const rateLimiter = createRateLimiter({ capacity: ${BUDGET}, refillPerSecond: 20 });
    export const identityPrincipal = (claims) => ({ userId: 'kc-' + claims.sub, roles: ['user'] });
  `);
  const build = await buildProject({ root: app.dir });
  assert.ok(build.ok, formatText(build.diagnostics));
  writeBuild(build);

  const { publicKey, privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const jwks = t.mock.method(globalThis, 'fetch', async (url) => {
    assert.equal(String(url), JWKS);
    return Response.json({ keys: [jwk(publicKey, 'rsa-1')] });
  });
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
  const send = await startInMemoryHost(t, join(app.dir, 'luxel.config.json'));
  assert.equal(jwks.mock.callCount(), 1, 'the identity gate warmed its key set');

  const cases = [
    ['plain IPv4 control', '198.51.100.1', '203.0.113.9'],
    ['IPv4 with port', '198.51.100.2:1111', '203.0.113.10:2222'],
    ['bracketed IPv6', '[2001:db8:1::7]', '[2001:db8:2::7]'],
    ['bracketed IPv6 with port', '[2001:db8:3::7]:443', '[2001:db8:4::7]:51234'],
    ['NAT64 /96', '64:ff9b::192.0.2.1', '64:ff9b::192.0.2.2'],
    ['local-use NAT64 /96', '64:ff9b:1::c000:201', '64:ff9b:1::c000:202'],
    ['local-use NAT64 with distinct /64s', '64:ff9b:1:c000:2:100::', '64:ff9b:1:c001:2:200::'],
    ['SIIT', '::ffff:0:192.0.2.1', '::ffff:0:192.0.2.2'],
    ['IPv4-compatible', '::192.0.2.1', '::192.0.2.2'],
    ['Teredo', '2001:0:4136:e378:8000:63bf:3fff:fdfe', '2001:0:4136:e378:8000:63bf:3fff:fdfd'],
    ['6to4 with rotating subnet', '2002:c000:201:1::1', (i) => `2002:c000:202:${i.toString(16)}::1`],
    ['quoted Forwarded', { Forwarded: 'for="[2001:db8:5::7]:443";proto=https' }, { Forwarded: 'for="[2001:db8:6::7]:51234"' }],
    ['malformed forwarded entry', {}, 'unknown'],
    ['mapped trust list', '198.51.100.7', '203.0.113.7', '::ffff:127.0.0.1'],
  ];

  for (const [name, victim, anonymous, trusted = PROXY] of cases) {
    await t.test(name, async () => {
      process.env.LUXEL_TRUST_PROXY = trusted;
      t.mock.timers.tick(2000);
      const now = Math.floor(Date.now() / 1000);
      const token = signJwt({ alg: 'RS256', typ: 'JWT', kid: 'rsa-1' }, { iss: ISSUER, sub: name, aud: 'account', iat: now - 5, exp: now + 300 }, privateKey);
      const hit = (headers) => send('/dom/contacts', { headers, remoteAddress: PROXY });
      const auth = { ...(typeof victim === 'string' ? forwardedFor(victim) : victim), Authorization: `Bearer ${token}` };
      const first = await hit(auth);
      assert.equal(first.status, 200, 'signed-in page before the anonymous burst');
      const cookie = first.headers['set-cookie'][0].split(';')[0];
      const burst = [];
      for (let i = 1; i <= 25; i += 1) {
        const headers = typeof anonymous === 'function' ? forwardedFor(anonymous(i)) : typeof anonymous === 'string' ? forwardedFor(anonymous) : anonymous;
        burst.push(await hit(headers));
      }
      assert.equal((await hit({ ...auth, Cookie: cookie })).status, 200, 'signed-in page after the anonymous burst');
      assert.deepEqual(burst.map((res) => res.status), [...Array(BUDGET).fill(302), ...Array(25 - BUDGET).fill(429)]);
      for (const res of burst.slice(0, BUDGET)) assert.equal(res.headers.location, '/dom/login');
      for (const res of burst.slice(BUDGET)) assert.equal(res.body, 'Too Many Requests');
    });
  }
});
