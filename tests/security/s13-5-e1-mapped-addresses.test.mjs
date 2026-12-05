// Sprint 13.5, E1 review r1 (finding 3): every spelling of an IPv4-mapped IPv6 address is one client.
//   1. `unmapped` gives the dotted IPv4 address for the dotted, hexadecimal, expanded and upper-case spellings of
//      the mapped range, and leaves every other address (and anything that is not an address) unchanged.
//   2. clientAddress returns the normalized address, for the socket peer and for a forwarded entry, and the
//      trusted-hop match sees a listed proxy in any spelling as listed.
//   3. addressGroup: two distinct IPv4 clients in hexadecimal form have two groups (they used to share
//      `0:0:0:0::/64`), and one client in dotted and hexadecimal form has one group.
//   4. A8 on luxel-host, behind a listed proxy: hexadecimal-mapped clients each have a bucket of their own, and one
//      client cannot get a second budget by switching spellings.
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { startHost } from '../../packages/gateway/dist/src/host.js';
import { addressGroup, clientAddress, unmapped } from '../../packages/gateway/dist/src/support.js';
import { templateApp } from '../helpers/template-app.mjs';

const req = (headers, remoteAddress) => ({ headers, socket: { remoteAddress } });

/** Spellings of 198.51.100.7 in the IPv4-mapped range. */
const SPELLINGS = ['::ffff:198.51.100.7', '::FFFF:198.51.100.7', '::ffff:c633:6407', '::FFFF:C633:6407', '0:0:0:0:0:ffff:c633:6407', '0000:0000:0000:0000:0000:ffff:c633:6407', '0:0:0:0:0:ffff:198.51.100.7', '0:0::ffff:c633:6407', '::ffff:C633:6407'];

test('1. every spelling of a mapped address is its dotted IPv4 address; anything else is unchanged', () => {
  for (const spelling of SPELLINGS) assert.equal(unmapped(spelling), '198.51.100.7', spelling);
  assert.equal(unmapped('::ffff:0102:0304'), '1.2.3.4');
  assert.equal(unmapped('::ffff:0:0'), '0.0.0.0');
  assert.equal(unmapped('::ffff:ffff:ffff'), '255.255.255.255');
  // Controls: not in the mapped range, or not an address.
  for (const other of ['198.51.100.7', '::1', '::', '2001:db8::1', '::fffe:c633:6407', '1::ffff:c633:6407', '::ffff:1:c633:6407', '::c633:6407', '64:ff9b::198.51.100.7', 'fe80::1%lo0', '::ffff:1.2.3', 'unknown', '']) {
    assert.equal(unmapped(other), other, other);
  }
});

test('2. clientAddress returns the normalized address and matches a listed hop in any spelling', () => {
  // The socket peer, untrusted.
  assert.equal(clientAddress(req({}, '::ffff:c633:6407'), '0'), '198.51.100.7');
  assert.equal(clientAddress(req({}, '::ffff:198.51.100.7'), '0'), '198.51.100.7');
  // A forwarded entry behind a listed proxy.
  for (const spelling of SPELLINGS) assert.equal(clientAddress(req({ 'x-forwarded-for': spelling }, '10.0.0.1'), '10.0.0.1'), '198.51.100.7', spelling);
  // A listed hop in hexadecimal form is skipped like its dotted form: the client is the entry left of it.
  assert.equal(clientAddress(req({ 'x-forwarded-for': '203.0.113.9, ::ffff:ac10:505' }, '10.0.0.1'), '10.0.0.1, 172.16.5.5'), '203.0.113.9');
  assert.equal(clientAddress(req({ 'x-forwarded-for': '203.0.113.9, ::ffff:172.16.5.5' }, '10.0.0.1'), '10.0.0.1, 172.16.5.5'), '203.0.113.9');
  // A listed peer in hexadecimal form.
  assert.equal(clientAddress(req({ 'x-forwarded-for': '203.0.113.9' }, '::ffff:a00:1'), '10.0.0.0/8'), '203.0.113.9');
  // Control: an unlisted hop in hexadecimal form is the client.
  assert.equal(clientAddress(req({ 'x-forwarded-for': '203.0.113.9, ::ffff:ac10:506' }, '10.0.0.1'), '10.0.0.1, 172.16.5.5'), '172.16.5.6');
  // Control: IPv6 clients are unchanged.
  assert.equal(clientAddress(req({ 'x-forwarded-for': '2001:db8::7' }, '10.0.0.1'), '10.0.0.1'), '2001:db8::7');
});

test('3. addressGroup: distinct IPv4 clients never share a group, one client never has two', () => {
  assert.notEqual(addressGroup('::ffff:c633:6407'), addressGroup('::ffff:c633:6408'), 'two hexadecimal clients, two groups');
  assert.notEqual(addressGroup('::ffff:0102:0304'), addressGroup('::ffff:0506:0708'));
  for (const spelling of SPELLINGS) assert.equal(addressGroup(spelling), '198.51.100.7', spelling);
  // Control: IPv6 is still grouped by /64.
  assert.equal(addressGroup('2001:db8:1:2::1'), '2001:db8:1:2::/64');
});

// ---- 4. A8 on luxel-host ----

const KEPT = Object.fromEntries(['LUXEL_VIEW_KEYS', 'LUXEL_GATEWAY_LOG', 'LUXEL_TRUST_PROXY'].map((name) => [name, process.env[name]]));
/** The default address budget (createRateLimiter's default for the event limiter: 30, then 10 a second). */
const BUDGET = 30;
let app;
let host;
let origin;

before(async () => {
  process.env.LUXEL_VIEW_KEYS = `e1:${Buffer.alloc(32, 69).toString('base64')}`;
  process.env.LUXEL_GATEWAY_LOG = '0';
  // This test's peer (127.0.0.1) is a listed proxy: the forwarded entry is the client.
  process.env.LUXEL_TRUST_PROXY = '127.0.0.0/8, ::1';
  app = templateApp();
  host = await startHost(join(app.dir, 'luxel.config.json'), 0, '127.0.0.1');
  origin = `http://127.0.0.1:${host.port}`;
});

after(async () => {
  await host?.close();
  app?.remove();
  for (const [name, value] of Object.entries(KEPT)) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
});

const META = { 'Sec-Fetch-Site': 'same-origin', 'Sec-Fetch-Mode': 'cors', 'Sec-Fetch-Dest': 'empty' };
const stateLoad = async (from) => {
  const res = await fetch(`${origin}/_luxel/view/contacts`, { headers: { ...META, 'X-Forwarded-For': from } });
  await res.arrayBuffer();
  return res.status;
};
/** `::ffff:` and the hexadecimal form of 198.18.<third>.<fourth>. */
const hex = (third, fourth) => `::ffff:c612:${((third << 8) | fourth).toString(16)}`;

test('4. A8: hexadecimal-mapped clients have buckets of their own; switching spellings gives no second budget', async (t) => {
  // The limiter's clock stands still: sharing, not request timing, decides the result.
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
  // One client (198.18.0.1, hexadecimal form) spends its whole budget.
  const spent = [];
  for (let i = 0; i < BUDGET + 2; i += 1) spent.push(await stateLoad(hex(0, 1)));
  assert.ok(spent.slice(0, BUDGET - 5).every((s) => s === 401), `within the budget: ${spent}`);
  assert.equal(spent.at(-1), 429, `the budget is spent: ${spent}`);
  // Another IPv4 client in hexadecimal form is not in that bucket.
  const others = [];
  for (let i = 2; i < 12; i += 1) others.push(await stateLoad(hex(0, i)));
  assert.deepEqual([...new Set(others)], [401], `distinct hexadecimal clients do not share a bucket: ${others}`);
  // The same client in its dotted forms (mapped or plain) is the same, spent bucket.
  for (const spelling of ['::ffff:198.18.0.1', '198.18.0.1', '0:0:0:0:0:ffff:c612:1']) assert.equal(await stateLoad(spelling), 429, spelling);
});
