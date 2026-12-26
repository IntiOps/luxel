// Sprint 8, Step 7 (H-MULTI): the E2E specs start luxel-host through this drop-in for spawn().
// Without LUXEL_E2E_CLUSTER it IS spawn(). With LUXEL_E2E_CLUSTER=1, an luxel-host command starts
// a cluster instead (tests/cluster/infra.mjs): 3 nodes behind Caddy listening on the port the spec
// asked for, round-robin, no affinity, sessions in PostgreSQL. The specs run unchanged; every
// request they make is spread over the 3 nodes. Other commands (the baselines) are spawned as is.
// The nodes listen on the three ports ports.mjs keeps for that front, inside the run's own block of ports.
// On Linux a front from the Docker image shares this machine's network (`hostNetwork`, tests/cluster/infra.mjs): a
// bridged container adds and removes a network interface, and each time Chromium fails the requests that are
// waiting for a connection (net::ERR_NETWORK_CHANGED) in the pages the other workers are loading.
//
// LUXEL_E2E_HOST_LOGS=<directory> keeps what the hosts print on their standard output, which the specs throw
// away: one file per host (`host-<port>.log`; in cluster mode one per node, `host-<front>-node-<port>.log`). It
// turns the hosts' access log on (LUXEL_ACCESS_LOG=1: method, route, status, time and request id of every answer),
// which cluster mode has on already. For telling which request a failing run lost; off by default, and nothing a
// spec asserts depends on it.
import { spawn } from 'node:child_process';
import { appendFileSync, closeSync, mkdirSync, openSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { startCluster } from '../cluster/infra.mjs';
import { CLUSTER, nodePorts } from './ports.mjs';

const RESULTS = join(import.meta.dirname, '.results');
const LOGS = process.env.LUXEL_E2E_HOST_LOGS;

/** @type {typeof spawn} */
export function spawnLuxel(command, args, options) {
  const isHost = Array.isArray(args) && String(args[0]).endsWith('gateway/dist/src/cli.js');
  if (!isHost) return spawn(command, args, options);
  if (LOGS) mkdirSync(LOGS, { recursive: true });
  if (!CLUSTER) {
    // Kept only where the spec ignores the host's standard output; a spec that reads it keeps reading it.
    if (!LOGS || !Array.isArray(options?.stdio) || options.stdio[1] !== 'ignore') return spawn(command, args, options);
    const out = openSync(join(LOGS, `host-${options.env?.PORT ?? 'unknown'}.log`), 'a');
    try {
      return spawn(command, args, { ...options, env: { ...options.env, LUXEL_ACCESS_LOG: '1' }, stdio: [options.stdio[0], out, options.stdio[2]] });
    } finally {
      closeSync(out);
    }
  }
  const env = Object.fromEntries(Object.entries(options?.env ?? {}).filter(([k]) => k !== 'PORT'));
  const listen = Number(options?.env?.PORT);
  // The configuration the spec asked for (a spec may serve its own build of the app), not always the lab's.
  const config = typeof args[1] === 'string' && args[1].endsWith('.json') ? args[1] : undefined;
  const onNodeLine = LOGS ? (port, line) => appendFileSync(join(LOGS, `host-${listen}-node-${port}.log`), `${line}\n`) : undefined;
  const started = startCluster({ listen, env, nodePorts: nodePorts(listen), hostNetwork: true, ...(config ? { config } : {}), ...(onNodeLine ? { onNodeLine } : {}) });
  started.catch((error) => console.error('luxel cluster:', error));
  return /** @type {any} */ ({
    kill() {
      started
        .then(async (cluster) => {
          // The spread of this spec's requests over the nodes (evidence for H-MULTI).
          mkdirSync(RESULTS, { recursive: true });
          writeFileSync(join(RESULTS, `cluster-spread-${listen}.json`), JSON.stringify({ listen, caddy: cluster.caddy, requests: cluster.nodes.map((n) => n.requests) }));
          await cluster.stop();
        })
        .catch(() => {});
      return true;
    },
  });
}
