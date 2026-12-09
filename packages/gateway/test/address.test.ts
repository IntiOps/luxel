import assert from 'node:assert/strict';
import type { IncomingMessage } from 'node:http';
import { test } from 'node:test';
import { addressGroup, clientAddress, clientAddressGroup, parseTrustedProxies } from '../src/support.js';

const mixedIPv6 = [
  '2001:db8::1:2:3:192.0.2.1',
  '2001:db8:0:1:2:3:c000:201',
  '2001:0DB8:0000:0001:0002:0003:C000:0201',
  '2001:0DB8:0000:0001:0002:0003:192.0.2.1',
];

function request(peer: string, forwarded: string | undefined, standard?: string | string[]): IncomingMessage {
  return { socket: { remoteAddress: peer }, headers: { 'x-forwarded-for': forwarded, forwarded: standard } } as unknown as IncomingMessage;
}

test('addressGroup gives equivalent IPv6 spellings the same /64', () => {
  const cases = [
    ['2001:db8:0:1::/64', [...mixedIPv6, '2001:db8::1:2:3:192.0.2.1%eth0']],
    ['0:1:2:3::/64', ['::1:2:3:4:5:192.0.2.1', '0:1:2:3:4:5:c000:201']],
    ['2001:db8:1:2::/64', ['2001:db8:1:2::', '2001:0DB8:0001:0002:0:0:0:0']],
    ['fe80:0:0:0::/64', ['fe80::1%eth0', 'FE80:0000:0000:0000:0000:0000:0000:0001']],
  ] as const;
  for (const [group, spellings] of cases) {
    for (const spelling of spellings) assert.equal(addressGroup(spelling), group, spelling);
  }
});

test('addressGroup keeps distinct IPv6 /64s separate', () => {
  const first = addressGroup('2001:db8::1:2:3:192.0.2.1');
  const second = addressGroup('2001:db8::2:2:3:192.0.2.1');
  assert.notEqual(first, second);
  assert.notEqual(first, addressGroup('2001:db8::2:3:c000:201'));
});

test('addressGroup keeps IPv4 and IPv4-mapped IPv6 on the IPv4 address', () => {
  for (const spelling of ['192.0.2.1', '::ffff:192.0.2.1', '::FFFF:C000:0201', '0:0:0:0:0:FFFF:C000:0201']) {
    assert.equal(addressGroup(spelling), '192.0.2.1', spelling);
  }
  assert.equal(addressGroup('::ffff:192.0.2.2'), '192.0.2.2');
});

test('trusted IPv6 peers and forwarded hops match across equivalent spellings', () => {
  const client = '198.51.100.7';
  for (const spelling of mixedIPv6) {
    for (const trusted of [spelling, `${spelling}/64`]) {
      const proxies = parseTrustedProxies(trusted);
      assert.ok(proxies);
      for (const peer of mixedIPv6) {
        assert.ok(proxies.check(peer, 'ipv6'), `${peer} in ${trusted}`);
        assert.equal(clientAddress(request(peer, client), trusted), client, `${peer} in ${trusted}`);
        assert.equal(clientAddress(request('10.0.0.1', `${client}, ${peer}`), `10.0.0.1, ${trusted}`), client);
      }
      const other = '2001:db8::2:2:3:c000:201';
      assert.equal(proxies.check(other, 'ipv6'), false);
      assert.equal(clientAddress(request(other, client), trusted), other);
    }
  }
});

test('a forwarded IPv6 client uses one rate-limit key across equivalent spellings', () => {
  const proxy = '10.0.0.1';
  for (const spelling of mixedIPv6) {
    assert.equal(addressGroup(clientAddress(request(proxy, spelling), proxy)), '2001:db8:0:1::/64', spelling);
  }
});

const embeddedIPv4 = [
  ['NAT64 /96', ['64:ff9b::192.0.2.1', '0064:FF9B:0:0:0:0:C000:0201'], '64:ff9b::192.0.2.2'],
  ['Local-use NAT64 /96', ['64:ff9b:1::c000:201', '0064:FF9B:0001:0000:0000:0000:C000:0201', '64:ff9b:1::192.0.2.1'], '64:ff9b:1::c000:202'],
  ['SIIT', ['::ffff:0:192.0.2.1', '0:0:0:0:ffff:0:c000:201'], '::ffff:0:192.0.2.2'],
  ['IPv4-compatible', ['::192.0.2.1', '::c000:201'], '::192.0.2.2'],
  ['Teredo', ['2001:0:4136:e378:8000:63bf:3fff:fdfe', '2001:0:abcd:ef01:0:1234:3fff:fdfe'], '2001:0:4136:e378:8000:63bf:3fff:fdfd'],
  ['6to4', ['2002:c000:201:1::1', '2002:C000:0201:FFFF::5'], '2002:c000:202:1::1'],
] as const;

for (const [form, first, second] of embeddedIPv4) {
  test(`${form} uses a bucket per embedded IPv4 client`, () => {
    assert.equal(addressGroup('192.0.2.1'), '192.0.2.1');
    for (const spelling of first) assert.equal(addressGroup(spelling), '192.0.2.1', spelling);
    assert.equal(addressGroup(second), '192.0.2.2');
  });
}

test('local-use NAT64 with nonzero bits between /48 and /96 stays grouped by /64', () => {
  for (const spelling of ['64:ff9b:1:c000:2:100::', '0064:FF9B:0001:C000:0002:0100:0000:0000', '64:ff9b:1:c000:2:100:909:909', '64:ff9b:1:c000:2:200::']) {
    assert.equal(addressGroup(spelling), '64:ff9b:1:c000::/64', spelling);
  }
  assert.equal(addressGroup('64:ff9b:1:abcd::c000:201'), '64:ff9b:1:abcd::/64');
  assert.equal(addressGroup('64:ff9b:1:0:1:0:c000:201'), '64:ff9b:1:0::/64');
  assert.equal(addressGroup('64:ff9b:1:0:0:1:c000:201'), '64:ff9b:1:0::/64');
});

test('network-specific NAT64 prefixes keep their IPv6 /64 buckets', () => {
  assert.equal(addressGroup('2001:db8:64::c000:201'), '2001:db8:64:0::/64');
  assert.equal(addressGroup('2001:db8:64::c000:202'), '2001:db8:64:0::/64');
});

test('adjacent prefixes and the IPv6 unspecified and loopback addresses keep their /64 keys', () => {
  assert.equal(addressGroup('64:ff9b::192.0.2.1'), '192.0.2.1');
  assert.equal(addressGroup('64:ff9b:1:c000:102:100::'), '64:ff9b:1:c000::/64', 'reserved NAT64 octet is nonzero');
  assert.equal(addressGroup('64:ff9b:2:c000:2:100::'), '64:ff9b:2:c000::/64');
  assert.equal(addressGroup('::'), '0:0:0:0::/64');
  assert.equal(addressGroup('::1'), '0:0:0:0::/64');
});

test('addressGroup gives every malformed address the same bucket', () => {
  for (const input of ['::ffff:1.2.3', '203.0.113.256', 'arbitrary text', '', 'unparseable@10.0.0.1']) {
    assert.equal(addressGroup(input), '0:0:0:0::/64', input);
  }
});

const proxy = '10.0.0.1';
const client = '198.51.100.7';

for (const [spelling, expected] of [
  [`${client}:51234`, client],
  ['[2001:db8::7]', '2001:db8::7'],
  ['[2001:db8::7]:443', '2001:db8::7'],
  ['[::ffff:c633:6407]:443', client],
  ['[fe80::7%eth0]:443', 'fe80::7'],
] as const) {
  test(`X-Forwarded-For accepts ${spelling} from a trusted peer`, () => {
    assert.equal(clientAddress(request(proxy, client), proxy), client);
    assert.equal(clientAddress(request(proxy, spelling), proxy), expected);
    assert.equal(clientAddress(request(proxy, `203.0.113.9, ${spelling}, 172.16.5.5:444`), `${proxy}, 172.16.5.5`), expected);
    assert.equal(clientAddress(request(proxy, spelling), '172.16.5.5'), proxy);
  });
}

test('Forwarded uses the same trusted-hop walk and handles quoted values and separators', () => {
  const trusted = `${proxy}, 172.16.5.5`;
  const chain = [String.raw`for=203.0.113.9, For="[2001:db8::7]:443";ext="a,;\"b"`, 'proto=https;for="172.16.5.5:444"'];
  assert.equal(clientAddress(request(proxy, `${client}, 172.16.5.5`), trusted), client);
  assert.equal(clientAddress(request(proxy, undefined, chain), trusted), '2001:db8::7');
  assert.equal(clientAddress(request(proxy, undefined, 'for=198.51.100.7'), trusted), client);
  assert.equal(clientAddress(request(proxy, undefined, 'for="198.51.100.7:443"'), trusted), client);
  assert.equal(clientAddress(request(proxy, undefined, `for="malformed, for=${client}`), trusted), client, 'the walk stops before older entries');
  assert.equal(clientAddress(request(proxy, client, chain), trusted), client, 'X-Forwarded-For takes precedence');
  assert.equal(clientAddress(request(proxy, undefined, chain), '172.16.5.5'), proxy);
});

test('a client-supplied X-Forwarded-For takes precedence over the trusted proxy’s Forwarded header', () => {
  const proxyHeader = `for=${client}`;
  assert.equal(clientAddress(request(proxy, undefined, proxyHeader), proxy), client);
  assert.equal(clientAddress(request(proxy, '203.0.113.9', proxyHeader), proxy), '203.0.113.9');
});

test('Forwarded chooses the client using only the for parameter', () => {
  assert.equal(clientAddress(request(proxy, undefined, 'for=1.2.3.4;host=example.com:8080'), proxy), '1.2.3.4');
  assert.equal(clientAddress(request(proxy, undefined, 'by=[2001:db8::5]:443;For=1.2.3.4;proto=https'), proxy), '1.2.3.4');
});

test('a malformed forwarded entry stops the walk and uses one separate bucket per trusted hop', () => {
  const trusted = `${proxy}, 172.16.5.5, 2001:db8::5`;
  const key = (xff: string | undefined, forwarded?: string) => clientAddressGroup(request(proxy, xff, forwarded), trusted);
  assert.equal(key(client), client);
  assert.equal(key(undefined), proxy);
  for (const invalid of ['unknown', '_hidden', '198.51.100.7:65536', '[198.51.100.7]:443', '[2001:db8::7]:x', '[2001:db8::7']) {
    assert.equal(key(`${client}, ${invalid}`, `for=${client}`), 'unparseable@10.0.0.1', invalid);
  }
  for (const invalid of ['for=unknown', 'for=_hidden', 'by=10.0.0.1', 'for=198.51.100.7;for=203.0.113.9', 'for="[2001:db8::7]:443']) {
    assert.equal(key(undefined, `for=${client}, ${invalid}`), 'unparseable@10.0.0.1', invalid);
  }
  assert.equal(key(`${client}, unknown, 172.16.5.5`), 'unparseable@172.16.5.5');
  assert.equal(key(undefined, `for=${client}, for=unknown, for=172.16.5.5`), 'unparseable@172.16.5.5');
  assert.equal(key('unknown, 2001:db8::5'), 'unparseable@20010db8000000000000000000000005');
  assert.equal(key('unknown, [2001:0DB8:0:0::5]:443'), 'unparseable@20010db8000000000000000000000005');
});

test('mapped trusted entries match peers and forwarded hops in either spelling', () => {
  assert.equal(clientAddress(request('::ffff:a00:1', client), proxy), client);
  for (const trusted of ['::ffff:10.0.0.1', '::FFFF:a00:1', '::ffff:10.0.0.1/128', '::ffff:10.0.0.0/104']) {
    assert.ok(parseTrustedProxies(trusted)?.check(proxy, 'ipv4'), trusted);
    assert.equal(clientAddress(request(proxy, client), trusted), client);
    assert.equal(clientAddress(request('192.0.2.1', `${client}, ::ffff:a00:1`), `192.0.2.1, ${trusted}`), client);
    assert.equal(clientAddress(request('11.0.0.1', client), trusted), '11.0.0.1');
  }
  assert.throws(() => parseTrustedProxies('::ffff:10.0.0.0/104,11.0.0.0/8,12.0.0.0/8,13.0.0.0/8,14.0.0.0/8'), /LUXEL_TRUST_PROXY/);
  assert.ok(parseTrustedProxies('::ffff:10.0.0.0/104,10.0.0.0/8,11.0.0.0/8,12.0.0.0/8,13.0.0.0/8'));
});

test('zone-bearing peers and forwarded hops use the client bucket without matching the trust list', () => {
  assert.equal(clientAddress(request('fe80::1', client), 'fe80::1'), client);
  for (const trusted of ['fe80::1', 'fe80::/64', 'fe80::1%eth0', 'fe80::1%eth0/64']) {
    assert.equal(clientAddress(request('fe80::1%eth1', client), trusted), 'fe80::1');
    assert.equal(clientAddress(request('fe80:0:0:1::1%eth0', client), trusted), 'fe80:0:0:1::1');
  }
  for (const trusted of [`${proxy}, fe80::1`, `${proxy}, fe80::/64`]) {
    assert.equal(clientAddress(request(proxy, `${client}, fe80::1%eth1`), trusted), 'fe80::1');
    assert.equal(clientAddress(request(proxy, `${client}, [fe80::1%eth0]:443`), trusted), 'fe80::1');
    assert.equal(clientAddress(request(proxy, undefined, `for=${client}, for="[fe80::1%eth0]:443"`), trusted), 'fe80::1');
  }
  assert.equal(clientAddress(request('fe80::1%eth0', client), 'fe80::1%eth0'), 'fe80::1');
  assert.equal(clientAddress(request(proxy, `${client}, fe80::1%eth1`), `${proxy}, fe80::1%eth0`), proxy);
  assert.equal(clientAddress(request('::ffff:10.0.0.1%eth0', client), proxy), proxy);
});

test('translated IPv6 addresses are grouped for rate limits while trust still matches the peer address', () => {
  assert.equal(clientAddress(request(proxy, client), proxy), client);
  assert.equal(clientAddress(request('64:ff9b::10.0.0.1', client), proxy), '64:ff9b::10.0.0.1');
  assert.equal(addressGroup(clientAddress(request('64:ff9b::10.0.0.1', client), proxy)), proxy);
});
