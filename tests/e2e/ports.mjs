// Ports for the E2E servers, per Playwright worker (Sprint 6, Step 7): each worker gets its own
// range, so spec files run in parallel without colliding. Offsets are fixed per spec.
//
// A run owns ONE BLOCK of 2000 ports, BASE to BASE + 1999, and listens on no fixed port outside it:
//
//   BASE + worker × 200 + offset
//       a server a spec starts: port(offset), offset 101 to 199 (BASE + 101 to BASE + 799 with four workers);
//   BASE + 800 + worker × 300 + (offset − 101) × 3 + i
//       in cluster mode (LUXEL_E2E_CLUSTER=1), node i (0 to 2) of the three hosts behind the front that listens
//       on port(offset): nodePorts(port(offset)) (BASE + 800 to BASE + 1996).
//
// BASE is 9800, or LUXEL_E2E_PORT_BASE for a checkout that runs this suite beside another one on the same
// machine (with the same base, a spec talks to the other checkout's server). The rule for a base, checked when
// the suite is loaded, before any server starts:
//
//   1. BASE = 1800 + 2000 × k. The blocks of two different bases then share no port, in either mode.
//   2. The whole block is outside the ports the kernel hands to outgoing connections (the ephemeral range:
//      /proc/sys/net/ipv4/ip_local_port_range on Linux, 32768 to 60999 by default; taken as 32768 to 65535 where
//      it cannot be read). A server that listens on a fixed port inside that range fails now and then with
//      address-in-use, because any connection of the machine (the suite's PostgreSQL clients, docker-proxy, the
//      browser, another process) may hold that port at that moment. Before this rule the nodes of cluster mode
//      listened on port(offset) + 10000 + i × 1000: inside the default range for every base from 19969 up.
//
// With the default range the bases are 1800, 3800 … 29800 (fifteen; 9800 is the default) and 61800. Anything
// else is refused with that list; so is the default on a machine whose ephemeral range reaches 9800 to 11799.
// Workers (E2E_WORKERS): at most 4 in cluster mode, where the block holds the nodes of four, and 10 otherwise.
//
// Outside the rule: a port the kernel picks (a spec that listens on port 0: routes.spec.mjs, dev-session.spec.mjs)
// comes from the ephemeral range and is free when it is given; the a11y suite's own servers (9981 and up,
// tests/a11y/helpers.mjs) are fixed whatever the base.
import { readFileSync } from 'node:fs';

export const DEFAULT_BASE = 9800;
export const BLOCK = 2000;
const FIRST_BASE = 1800;
const WORKER_PORTS = 200;
const FIRST_OFFSET = 101;
const LAST_OFFSET = 199;
const NODES = 3;
const NODES_AT = 800;
const WORKER_NODES = 300;
const LIMIT = { cluster: (BLOCK - NODES_AT) / WORKER_NODES, single: BLOCK / WORKER_PORTS };

/** [first, last] of the ports the kernel gives to outgoing connections on this machine. */
export function ephemeralRange() {
  try {
    const [first, last] = readFileSync('/proc/sys/net/ipv4/ip_local_port_range', 'utf8').trim().split(/\s+/).map(Number);
    if (Number.isInteger(first) && Number.isInteger(last) && first <= last) return [first, last];
  } catch {}
  return [32768, 65535];
}

/** The bases a run may use on a machine with that ephemeral range. */
export function allowedBases([first, last] = ephemeralRange()) {
  const bases = [];
  for (let base = FIRST_BASE; base + BLOCK - 1 <= 65535; base += BLOCK) if (base + BLOCK - 1 < first || base > last) bases.push(base);
  return bases;
}

/** How many Playwright workers a run may have. */
export const workerLimit = (cluster) => (cluster ? LIMIT.cluster : LIMIT.single);

/**
 * The ports of one worker of one run. `named`: the base came from LUXEL_E2E_PORT_BASE (the message says so).
 * Throws when the base or the worker cannot keep the rule above.
 */
export function portLayout({ base = DEFAULT_BASE, worker = 0, cluster = false, ephemeral = ephemeralRange(), named = false } = {}) {
  const allowed = allowedBases(ephemeral);
  if (!allowed.includes(base)) {
    const nearest = [allowed.filter((b) => b < base).at(-1), allowed.find((b) => b > base)].filter((b) => b !== undefined);
    throw new Error(
      `${named ? `LUXEL_E2E_PORT_BASE=${base}` : `the default E2E port base ${base}`} cannot be used on this machine. ` +
        `A run owns the ${BLOCK} ports from its base, so a base is ${FIRST_BASE} + ${BLOCK} × k (two bases never share a port) ` +
        `and its block must be outside the ephemeral ports (${ephemeral[0]} to ${ephemeral[1]} here), where a fixed port fails now and then with address-in-use. ` +
        (allowed.length === 0
          ? 'No base keeps that rule with this ephemeral range.'
          : `Set LUXEL_E2E_PORT_BASE to one of: ${allowed.join(', ')}${Number.isFinite(base) && nearest.length > 0 ? ` (nearest: ${nearest.join(', ')})` : ''}.`) +
        ' See tests/e2e/ports.mjs.',
    );
  }
  const limit = workerLimit(cluster);
  if (!Number.isInteger(worker) || worker < 0 || worker >= limit) {
    throw new Error(`E2E worker ${worker}: ${cluster ? 'in cluster mode ' : ''}a run has at most ${limit} workers (E2E_WORKERS), the ones its block of ${BLOCK} ports holds. See tests/e2e/ports.mjs.`);
  }
  const first = base + worker * WORKER_PORTS;
  return {
    /** The port of a server of this worker. */
    port(offset) {
      if (!Number.isInteger(offset) || offset < FIRST_OFFSET || offset > LAST_OFFSET) throw new Error(`port(${offset}): an offset is ${FIRST_OFFSET} to ${LAST_OFFSET}. See tests/e2e/ports.mjs.`);
      return first + offset;
    },
    /** Cluster mode: the ports of the three nodes behind the front that listens on `listen`, a port of port(). */
    nodePorts(listen) {
      const offset = listen - first;
      if (!Number.isInteger(offset) || offset < FIRST_OFFSET || offset > LAST_OFFSET) throw new Error(`a clustered host listens on a port of port() (${first + FIRST_OFFSET} to ${first + LAST_OFFSET} for this worker), not on ${listen}. See tests/e2e/ports.mjs.`);
      const start = base + NODES_AT + worker * WORKER_NODES + (offset - FIRST_OFFSET) * NODES;
      return Array.from({ length: NODES }, (_, i) => start + i);
    },
  };
}

const named = process.env.LUXEL_E2E_PORT_BASE !== undefined;
export const CLUSTER = process.env.LUXEL_E2E_CLUSTER === '1';
const layout = portLayout({ base: named ? Number(process.env.LUXEL_E2E_PORT_BASE) : DEFAULT_BASE, worker: Number(process.env.TEST_PARALLEL_INDEX ?? 0), cluster: CLUSTER, named });
export const port = layout.port;
export const nodePorts = layout.nodePorts;
