// Sprint 8, Step 7 (H-MULTI): the E2E specs start luxel-host through this drop-in for spawn().
// Without LUXEL_E2E_CLUSTER it IS spawn(). With LUXEL_E2E_CLUSTER=1, an luxel-host command starts
// a cluster instead (tests/cluster/infra.mjs): 3 nodes behind Caddy listening on the port the spec
// asked for, round-robin, no affinity, sessions in PostgreSQL. The specs run unchanged; every
// request they make is spread over the 3 nodes. Other commands (the baselines) are spawned as is.
import { spawn } from 'node:child_process';
import { writeFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { startCluster } from '../cluster/infra.mjs';

const CLUSTER = process.env.LUXEL_E2E_CLUSTER === '1';
const RESULTS = join(import.meta.dirname, '.results');

/** @type {typeof spawn} */
export function spawnLuxel(command, args, options) {
  const isHost = Array.isArray(args) && String(args[0]).endsWith('gateway/dist/src/cli.js');
  if (!CLUSTER || !isHost) return spawn(command, args, options);
  const env = Object.fromEntries(Object.entries(options?.env ?? {}).filter(([k]) => k !== 'PORT'));
  const listen = Number(options?.env?.PORT);
  // The configuration the spec asked for (a spec may serve its own build of the app), not always the lab's.
  const config = typeof args[1] === 'string' && args[1].endsWith('.json') ? args[1] : undefined;
  const started = startCluster({ listen, env, ...(config ? { config } : {}) });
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
