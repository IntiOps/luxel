// Sprint 12.6, E1 (item 3): LUXEL_TRUST_PROXY is an explicit list of trusted hops (addresses or CIDRs).
// There is no "trust all", and the default trusts nothing.
//   1. Only a trusted peer's X-Forwarded-For counts: from any other peer the address is the socket's, whatever the
//      header says. Exact addresses and CIDRs, IPv4 and IPv6, an IPv4-mapped peer.
//   2. Behind several trusted hops the client is the first untrusted address from the right; a malformed entry
//      stops the walk at the last trusted hop's unparseable bucket; a header of trusted hops only gives its leftmost one.
//   3. No "trust all": `1`, `0.0.0.0/0`, `::/0`, `*`, lists that add up to everything (CIDRs wider than /8 for
//      IPv4 or /16 for IPv6, the IPv4-mapped range) and malformed lists trust nothing at request time, and the
//      host refuses them at start (the problem names the variable, never the value). Unset and `0` trust nothing.
//   3b. No "trust all" by union either: entries that each pass the width limit but together cover every address of
//      a family, or more than four of the widest entries would (a /6 for IPv4, a /14 for IPv6), are refused at
//      start and trust nothing at request time (256 /8s, mixed /8 and /9 lists, overlaps, all but one /8, the
//      IPv4-mapped range mixed in, 65 536 IPv6 /16s); the private ranges together stay accepted.
//   4. A8's limits: on luxel-host, a forged X-Forwarded-For from an untrusted peer does not change the address the
//      anonymous limit keys on (every forged address shares the peer's one bucket); from a listed peer, each
//      forwarded client has a bucket of its own.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { clientAddress, startHost } from '@luxel-framework/gateway';
import { productionProblems } from '../../packages/gateway/dist/src/host.js';
import { templateApp } from '../helpers/template-app.mjs';

const req = (headers, remoteAddress = '10.0.0.1') => ({ headers, socket: { remoteAddress } });
const xff = (value, peer) => req({ 'x-forwarded-for': value }, peer);

test('1. only a listed peer\'s X-Forwarded-For counts; any other peer is its socket address', () => {
  // Untrusted peer: the header is ignored, whatever it says.
  assert.equal(clientAddress(xff('198.51.100.7', '10.0.0.1'), '192.0.2.10'), '10.0.0.1');
  assert.equal(clientAddress(xff('198.51.100.7', '10.0.0.1'), '10.0.1.0/24'), '10.0.0.1');
  assert.equal(clientAddress(xff('198.51.100.7', '2001:db8::5'), '2001:db8:1::/48'), '2001:db8::5');
  // Listed peer, exact and CIDR, IPv4 and IPv6.
  assert.equal(clientAddress(xff('198.51.100.7', '10.0.0.1'), '10.0.0.1'), '198.51.100.7');
  assert.equal(clientAddress(xff('198.51.100.7', '10.0.0.1'), '192.0.2.10, 10.0.0.0/8'), '198.51.100.7');
  assert.equal(clientAddress(xff('2001:db8:9::1', '2001:db8::5'), '2001:db8::/32'), '2001:db8:9::1');
  assert.equal(clientAddress(xff('198.51.100.7', '::1'), '::1'), '198.51.100.7');
  // An IPv4-mapped peer (a dual-stack listener) matches its IPv4 entry, and the reverse.
  assert.equal(clientAddress(xff('198.51.100.7', '::ffff:10.0.0.1'), '10.0.0.0/8'), '198.51.100.7');
  assert.equal(clientAddress(xff('198.51.100.7', '::ffff:10.0.0.1'), '10.0.0.1'), '198.51.100.7');
  // A listed peer with no header, or an empty one, is the client itself.
  assert.equal(clientAddress(req({}, '10.0.0.1'), '10.0.0.1'), '10.0.0.1');
  assert.equal(clientAddress(xff('', '10.0.0.1'), '10.0.0.1'), '10.0.0.1');
  // Unset and `0` trust nothing; the default reads LUXEL_TRUST_PROXY.
  assert.equal(clientAddress(xff('198.51.100.7', '10.0.0.1'), undefined), '10.0.0.1');
  assert.equal(clientAddress(xff('198.51.100.7', '10.0.0.1'), '0'), '10.0.0.1');
  assert.equal(clientAddress(xff('198.51.100.7', '10.0.0.1'), ''), '10.0.0.1');
  const kept = process.env.LUXEL_TRUST_PROXY;
  try {
    process.env.LUXEL_TRUST_PROXY = '10.0.0.1';
    assert.equal(clientAddress(xff('198.51.100.7', '10.0.0.1')), '198.51.100.7');
    assert.equal(clientAddress(xff('198.51.100.7', '10.0.0.2')), '10.0.0.2');
    delete process.env.LUXEL_TRUST_PROXY;
    assert.equal(clientAddress(xff('198.51.100.7', '10.0.0.1')), '10.0.0.1');
  } finally {
    if (kept === undefined) delete process.env.LUXEL_TRUST_PROXY;
    else process.env.LUXEL_TRUST_PROXY = kept;
  }
});

test('2. several hops: the first untrusted address from the right; a malformed entry uses the last trusted hop’s unparseable bucket', () => {
  const trusted = '10.0.0.0/8, 172.16.5.5';
  // client, then a load balancer (172.16.5.5) that the peer (10.0.0.1) forwarded for.
  assert.equal(clientAddress(xff('198.51.100.7, 172.16.5.5', '10.0.0.1'), trusted), '198.51.100.7');
  // A forged left part of the header is never reached: the walk stops at the first untrusted entry.
  assert.equal(clientAddress(xff('203.0.113.66, 198.51.100.7, 172.16.5.5', '10.0.0.1'), trusted), '198.51.100.7');
  // Several header lines are one list.
  assert.equal(clientAddress(xff(['203.0.113.66, 198.51.100.7', '172.16.5.5'], '10.0.0.1'), trusted), '198.51.100.7');
  // Only one trusted hop: the last entry, whatever precedes it.
  assert.equal(clientAddress(xff('198.51.100.7, 172.16.5.5', '10.0.0.1'), '10.0.0.1'), '172.16.5.5');
  // Malformed entries stop the walk and are counted separately at the last trusted hop reached.
  assert.equal(clientAddress(xff('198.51.100.7, evil<script>', '10.0.0.1'), trusted), 'unparseable@10.0.0.1');
  assert.equal(clientAddress(xff('198.51.100.7, 1', '10.0.0.1'), trusted), 'unparseable@10.0.0.1');
  assert.equal(clientAddress(xff('x1.2.3.4, 172.16.5.5', '10.0.0.1'), trusted), 'unparseable@172.16.5.5');
  assert.equal(clientAddress(xff('198.51.100.7, , 172.16.5.5', '10.0.0.1'), trusted), 'unparseable@172.16.5.5');
  // Only trusted hops in the header: the leftmost one.
  assert.equal(clientAddress(xff('10.9.9.9, 172.16.5.5', '10.0.0.1'), trusted), '10.9.9.9');
  // Spaces around entries are ignored; IPv6 entries are taken as written.
  assert.equal(clientAddress(xff(' 2001:db8::1 ', '10.0.0.1'), trusted), '2001:db8::1');
});

test('3. no "trust all": catch-all and malformed values trust nothing and are refused at start', () => {
  const refusals = new Set();
  for (const value of [
    '1', 'true', '*', 'all', '0.0.0.0/0', '::/0', '10.0.0.1, 0.0.0.0/0', '10.0.0.1, ::/0',
    // Lists that add up to everything (two halves), or to every IPv4 peer through the IPv4-mapped range.
    '0.0.0.0/1, 128.0.0.0/1', '::/1, 8000::/1', '10.0.0.0/7', '::ffff:0.0.0.0/96', '::ffff:0:0/96', '::/8', '::/16', '::ffff:10.0.0.1/103', '::ffff:a00:1/129',
    '10.0.0.1/33', '10.0.0.300', 'gateway.local', '10.0.0.1,,10.0.0.2', '10.0.0.1/8x', 'fe80::1%',
    'fe80::1%eth0', 'fe80::1%eth0/64', '::ffff:10.0.0.1%eth0/128',
  ]) {
    assert.equal(clientAddress(xff('198.51.100.7', '10.0.0.1'), value), '10.0.0.1', `request time: ${value}`);
    const problems = productionProblems({ LUXEL_TRUST_PROXY: value }, {});
    const problem = problems.find((p) => p.startsWith('LUXEL_TRUST_PROXY'));
    assert.ok(problem, `refused at start: ${value} (${problems.join('; ')})`);
    refusals.add(problem);
  }
  // One fixed text for every refused value: the problem never carries the value.
  assert.equal(refusals.size, 1, [...refusals].join(' | '));
  assert.match([...refusals][0], /address|CIDR/);
  for (const value of ['0', '127.0.0.1', '127.0.0.1,::1', '10.0.0.0/8, 192.0.2.10', '2001:db8::/32', 'fd00:10:244::/56', ' 10.0.0.1 ', '::ffff:10.0.0.1', '::ffff:a00:1', 'fe80::1']) {
    assert.deepEqual(productionProblems({ LUXEL_TRUST_PROXY: value }, {}).filter((p) => p.startsWith('LUXEL_TRUST_PROXY')), [], `accepted: ${value}`);
  }
});

test('the production nginx example replaces X-Forwarded-For and strips Forwarded', () => {
  const guide = readFileSync(new URL('../../docs/guide/production.md', import.meta.url), 'utf8');
  const example = guide.match(/```nginx\nlimit_req_zone[^`]+```/)?.[0] ?? '';
  assert.match(example, /^\s*proxy_set_header X-Forwarded-For \$remote_addr;$/m);
  assert.match(example, /^\s*proxy_set_header Forwarded "";$/m);
});

// Lists whose entries each pass the per-entry width limit, but whose union trusts (nearly) every peer.
const slash8s = (from = 0, to = 256) => Array.from({ length: to - from }, (_, i) => `${from + i}.0.0.0/8`).join(',');
const slash9s = (from, to) => Array.from({ length: to - from }, (_, i) => `${(from + i) >> 1}.${(from + i) & 1 ? 128 : 0}.0.0/9`).join(',');
const ALL_IPV4_BY_8 = slash8s();
const UNIONS = [
  // Every IPv4 address: 256 /8s; the same with duplicates and overlaps; half by /8s and half by /9s.
  ALL_IPV4_BY_8,
  `${slash8s(0, 200)},${slash8s(100, 256)},10.0.0.1`,
  `${slash8s(0, 128)},${slash9s(256, 512)}`,
  // Every IPv4 address but one /8 (or one address): still trust-all in effect.
  slash8s(1, 256),
  `${slash8s(0, 255)},255.0.0.0/9,255.128.0.0/10,255.192.0.0/11,255.224.0.0/12,255.240.0.0/13`,
  // Just over the union limit: five /8s.
  slash8s(10, 15),
  // Every IPv4 address through the IPv4-mapped range, alone or mixed with IPv4 entries.
  `${slash8s(0, 128)},::ffff:128.0.0.0/97`,
  // Every IPv6 address: 65 536 /16s; and well over the IPv6 union limit: five /16s.
  Array.from({ length: 65536 }, (_, i) => `${i.toString(16)}::/16`).join(','),
  '2001::/16,2002::/16,2003::/16,2400::/16,2600::/16',
];

test('3b. no "trust all" by union: entries that each pass but together cover (nearly) everything are refused', () => {
  for (const value of UNIONS) {
    const label = `${value.slice(0, 60)}… (${value.split(',').length} entries)`;
    // Request time: a forged X-Forwarded-For from any peer keeps the socket address.
    assert.equal(clientAddress(xff('198.51.100.7', '203.0.113.9'), value), '203.0.113.9', `request time: ${label}`);
    assert.equal(clientAddress(xff('198.51.100.7', '10.0.0.1'), value), '10.0.0.1', `request time: ${label}`);
    assert.equal(clientAddress(xff('2001:db8::7', '2001:db8::5'), value), '2001:db8::5', `request time: ${label}`);
    // Start: refused with the one fixed text.
    const problem = productionProblems({ LUXEL_TRUST_PROXY: value }, {}).find((p) => p.startsWith('LUXEL_TRUST_PROXY'));
    assert.ok(problem, `refused at start: ${label}`);
    assert.equal(problem, productionProblems({ LUXEL_TRUST_PROXY: '1' }, {}).find((p) => p.startsWith('LUXEL_TRUST_PROXY')));
  }
  // Real deployments stay accepted: the private, loopback, CGNAT and link-local ranges together, four /8s, a
  // repeated entry, four /16s of IPv6.
  for (const value of [
    '10.0.0.0/8, 127.0.0.0/8, 172.16.0.0/12, 192.168.0.0/16, 100.64.0.0/10, 169.254.0.0/16, ::1, fd00::/16',
    slash8s(10, 14), '10.0.0.0/8, 10.0.0.0/8, 10.1.0.0/16', '2001::/16,2002::/16,2003::/16,2400::/16',
  ]) {
    assert.deepEqual(productionProblems({ LUXEL_TRUST_PROXY: value }, {}).filter((p) => p.startsWith('LUXEL_TRUST_PROXY')), [], `accepted: ${value}`);
  }
  assert.equal(clientAddress(xff('198.51.100.7', '13.1.2.3'), slash8s(10, 14)), '198.51.100.7');
});

// ---- 4. A8's limits on luxel-host (the create-luxel template) ----

/** The default address budget (createRateLimiter's default for the event limiter: 30, then 10 a second). */
const BUDGET = 30;

const META = { 'Sec-Fetch-Site': 'same-origin', 'Sec-Fetch-Mode': 'cors', 'Sec-Fetch-Dest': 'empty' };
async function burst(count, send) {
  const statuses = [];
  for (let i = 0; i < count; i += 1) {
    const res = await send(i);
    await res.arrayBuffer();
    statuses.push(res.status);
  }
  return statuses;
}

test('4. A8: a forged X-Forwarded-For from an untrusted peer shares the peer\'s bucket; a listed peer\'s clients have their own', async (t) => {
  const kept = Object.fromEntries(['LUXEL_VIEW_KEYS', 'LUXEL_GATEWAY_LOG', 'LUXEL_TRUST_PROXY'].map((name) => [name, process.env[name]]));
  let app;
  let host;
  t.after(async () => {
    await host?.close();
    app?.remove();
    for (const [name, value] of Object.entries(kept)) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  });
  process.env.LUXEL_VIEW_KEYS = `e1:${Buffer.alloc(32, 69).toString('base64')}`;
  process.env.LUXEL_GATEWAY_LOG = '0';
  // A listed proxy that is not this test's peer (127.0.0.1): the requests come from an untrusted peer.
  process.env.LUXEL_TRUST_PROXY = '192.0.2.10';
  app = templateApp();
  host = await startHost(join(app.dir, 'luxel.config.json'), 0, '127.0.0.1');
  const origin = `http://127.0.0.1:${host.port}`;
  const stateLoad = (from) => fetch(`${origin}/_luxel/view/contacts`, { headers: { ...META, 'X-Forwarded-For': from } });
  // The limiter's clock stands still: sharing, not request timing, decides the result.
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
  // Untrusted peer: every request forges another client address, and all of them spend the peer's one budget.
  const forged = await burst(BUDGET + 5, (i) => stateLoad(`203.0.113.${i + 1}`));
  assert.ok(forged.slice(0, BUDGET - 5).every((s) => s === 401), `within the budget: ${forged}`);
  assert.ok(forged.slice(BUDGET).every((s) => s === 429), `forged addresses do not escape the peer's bucket: ${forged}`);
  // The peer (127.0.0.1) listed: each forwarded client is keyed on its own address, a fresh budget each.
  process.env.LUXEL_TRUST_PROXY = '192.0.2.10, 127.0.0.0/8, ::1';
  try {
    const own = await burst(10, (i) => stateLoad(`198.18.0.${i + 1}`));
    assert.deepEqual([...new Set(own)], [401], `each forwarded client has a bucket of its own: ${own}`);
    // A catch-all list trusts nothing at request time: back to the peer's spent bucket.
    process.env.LUXEL_TRUST_PROXY = '0.0.0.0/0';
    assert.equal((await stateLoad('198.18.1.1').then(async (res) => (await res.arrayBuffer(), res.status))), 429);
    // So does a list whose entries each pass but together cover every address (256 /8s, plus IPv6 loopback):
    // every forged address is the peer's spent bucket, never a fresh one.
    process.env.LUXEL_TRUST_PROXY = `${ALL_IPV4_BY_8},::1`;
    const union = await burst(5, (i) => stateLoad(`198.18.2.${i + 1}`));
    assert.deepEqual([...new Set(union)], [429], `a trust-all union gives forged addresses no fresh bucket: ${union}`);
  } finally {
    process.env.LUXEL_TRUST_PROXY = '192.0.2.10';
  }
});
