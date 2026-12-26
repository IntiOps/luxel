// The E2E suite's port rule (tests/e2e/ports.mjs): a run owns the 2000 ports from its base, every port it
// listens on (single mode and cluster mode, every worker, every offset) is inside that block, the blocks of two
// bases share no port, no block touches the ephemeral range, and any other base is refused before a server starts.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { test } from 'node:test';
import { allowedBases, BLOCK, DEFAULT_BASE, ephemeralRange, portLayout, workerLimit } from '../e2e/ports.mjs';

const PORTS = join(import.meta.dirname, '..', 'e2e', 'ports.mjs');
const LINUX_DEFAULT = [32768, 60999];
const OFFSETS = Array.from({ length: 99 }, (_, i) => 101 + i);

/** Every port a run with that base listens on, in that mode, with as many workers as the mode allows. */
function portsOf(base, cluster, ephemeral) {
  const ports = [];
  for (let worker = 0; worker < workerLimit(cluster); worker += 1) {
    const layout = portLayout({ base, worker, cluster, ephemeral });
    for (const offset of OFFSETS) {
      ports.push(layout.port(offset));
      if (cluster) ports.push(...layout.nodePorts(layout.port(offset)));
    }
  }
  return ports;
}

test('every port of a run is inside its block, used once, outside the ephemeral range and above 1023', () => {
  for (const ephemeral of [LINUX_DEFAULT, [32768, 65535], [49152, 65535]]) {
    const bases = allowedBases(ephemeral);
    assert.ok(bases.includes(DEFAULT_BASE), `the default base is allowed with ${ephemeral}`);
    for (const base of bases) {
      for (const cluster of [false, true]) {
        const ports = portsOf(base, cluster, ephemeral);
        assert.equal(new Set(ports).size, ports.length, `base ${base}, cluster ${cluster}: no port twice`);
        for (const p of ports) {
          assert.ok(p >= base && p < base + BLOCK, `base ${base}: ${p} is in the block`);
          assert.ok(p > 1023 && p < 65536 && (p < ephemeral[0] || p > ephemeral[1]), `base ${base}: ${p} is outside ${ephemeral}`);
        }
      }
    }
  }
});

test('the blocks of two different bases share no port', () => {
  const bases = allowedBases(LINUX_DEFAULT);
  assert.deepEqual(bases, [1800, 3800, 5800, 7800, 9800, 11800, 13800, 15800, 17800, 19800, 21800, 23800, 25800, 27800, 29800, 61800]);
  for (let i = 1; i < bases.length; i += 1) assert.ok(bases[i] - bases[i - 1] >= BLOCK, `${bases[i - 1]} and ${bases[i]}`);
});

test('cluster mode: the nodes are three ports of the block, not port + 10000 + i × 1000', () => {
  const layout = portLayout({ base: 29800, worker: 3, cluster: true, ephemeral: LINUX_DEFAULT });
  assert.equal(layout.port(199), 30599);
  assert.deepEqual(layout.nodePorts(30599), [31794, 31795, 31796]);
  assert.deepEqual(portLayout({ cluster: true, ephemeral: LINUX_DEFAULT }).nodePorts(9901), [10600, 10601, 10602]);
  // A front that is not on a port of port() has no nodes.
  assert.throws(() => layout.nodePorts(30600), /port\(\)/);
  assert.throws(() => layout.nodePorts(12891), /port\(\)/);
});

test('a base that cannot keep the rule is refused, and the message names the bases that can', () => {
  for (const base of [24800, 9801, 10800, 31800, 33800, 59800, 63800, 800, 0, -1800, 9800.5, Number.NaN]) {
    assert.throws(() => portLayout({ base, ephemeral: LINUX_DEFAULT, named: true }), (error) => error.message.includes(`LUXEL_E2E_PORT_BASE=${base} cannot be used`) && error.message.includes('29800, 61800'), `base ${base}`);
  }
  assert.throws(() => portLayout({ base: 24800, ephemeral: LINUX_DEFAULT, named: true }), /nearest: 23800, 25800/);
  // The default is refused too where the ephemeral range reaches it; with nothing left, the message says so.
  assert.throws(() => portLayout({ ephemeral: [9000, 65535] }), /the default E2E port base 9800 cannot be used.*one of: 1800, 3800, 5800 \(nearest: 5800\)\./);
  assert.throws(() => portLayout({ ephemeral: [1024, 65535] }), /No base keeps that rule/);
});

test('a worker or an offset the block does not hold is refused', () => {
  assert.equal(workerLimit(true), 4);
  assert.equal(workerLimit(false), 10);
  assert.throws(() => portLayout({ worker: 4, cluster: true, ephemeral: LINUX_DEFAULT }), /at most 4 workers/);
  assert.throws(() => portLayout({ worker: 10, ephemeral: LINUX_DEFAULT }), /at most 10 workers/);
  const layout = portLayout({ ephemeral: LINUX_DEFAULT });
  for (const offset of [100, 200, 0, -1, 150.5, undefined]) assert.throws(() => layout.port(offset), /an offset is 101 to 199/);
});

test('the suite refuses a bad LUXEL_E2E_PORT_BASE when it is loaded', () => {
  const load = (env) => spawnSync(process.execPath, ['--input-type=module', '-e', `const { port, nodePorts } = await import(${JSON.stringify(PORTS)}); console.log(port(151), nodePorts(port(151)).join(' '));`], { encoding: 'utf8', env: { PATH: process.env.PATH, ...env } });
  const [first, last] = ephemeralRange();
  const good = allowedBases([first, last]).filter((b) => b !== DEFAULT_BASE)[0];
  const bad = good + 1000;
  const refused = load({ LUXEL_E2E_PORT_BASE: String(bad) });
  assert.notEqual(refused.status, 0);
  assert.match(refused.stderr, new RegExp(`LUXEL_E2E_PORT_BASE=${bad} cannot be used on this machine`));
  const kept = load({ LUXEL_E2E_PORT_BASE: String(good), LUXEL_E2E_CLUSTER: '1', TEST_PARALLEL_INDEX: '1' });
  assert.equal(kept.status, 0, kept.stderr);
  assert.equal(kept.stdout.trim(), `${good + 351} ${good + 1250} ${good + 1251} ${good + 1252}`);
});
