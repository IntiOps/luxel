// Sprint 8, Step 7 (ADR-035): an luxel-host cluster for tests and the bench. N nodes of the same
// app (examples/03-luxel), one shared PostgreSQL schema, sessions in PostgreSQL
// (LUXEL_SESSION_STORE=postgres), the same view keys; Caddy in front, round-robin, no affinity.
// On Linux each node runs on its own set of vCPUs (taskset). Caddy runs from CADDY_BIN, or `caddy`
// on the PATH, or the caddy:2-alpine Docker image (then the nodes are reached through
// host.docker.internal). Shared by tests/e2e (LUXEL_E2E_CLUSTER=1), tests/cluster and the bench.
import { execFileSync, spawn } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { availableParallelism, tmpdir } from 'node:os';
import { join } from 'node:path';

const ROOT = join(import.meta.dirname, '..', '..');
export const EXAMPLES = join(ROOT, 'examples');
const HOST_ARGS = ['node_modules/@luxel-framework/gateway/dist/src/cli.js', '03-luxel/luxel.config.json'];

const which = (bin) => {
  try {
    return execFileSync('sh', ['-c', `command -v ${bin}`], { encoding: 'utf8' }).trim() || null;
  } catch {
    return null;
  }
};
const hasTaskset = process.platform === 'linux' && which('taskset') !== null;

export async function waitHealthy(origin, { tries = 200, init } = {}) {
  for (let i = 0; i < tries; i += 1) {
    try {
      if ((await fetch(`${origin}/healthz`, init)).ok) return;
    } catch {}
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error(`${origin} did not become healthy`);
}

/**
 * Starts one luxel-host node. `cpus`: a taskset list ("0-15") on Linux; ignored elsewhere.
 * `onLine`: each line the node prints (its access log when LUXEL_ACCESS_LOG=1).
 */
/** `config`: the host configuration to serve, relative to examples/ (default: the lab's). */
export function startNode({ port, env, cpus, onLine, config, deployment }) {
  const host = deployment?.args ?? (config ? [HOST_ARGS[0], config] : HOST_ARGS);
  const args = hasTaskset && cpus ? ['-c', cpus, process.execPath, ...host] : host;
  const child = spawn(hasTaskset && cpus ? 'taskset' : process.execPath, args, {
    cwd: deployment?.dir ?? EXAMPLES,
    uid: deployment?.uid,
    gid: deployment?.gid,
    env: { ...(deployment?.env ?? process.env), ...env, PORT: String(port) },
    stdio: ['ignore', onLine ? 'pipe' : 'ignore', 'inherit'],
  });
  if (onLine) {
    let buffer = '';
    child.stdout.on('data', (chunk) => {
      buffer += chunk;
      for (let i = buffer.indexOf('\n'); i >= 0; i = buffer.indexOf('\n')) {
        onLine(buffer.slice(0, i));
        buffer = buffer.slice(i + 1);
      }
    });
  }
  return child;
}

/** A Caddyfile: round-robin over the nodes, no affinity; plain HTTP or TLS (internal CA) + HTTP/2. */
function caddyfile({ listen, upstreams, tls, protocols = 'h1 h2', bind }) {
  return `{
\tadmin off
\tauto_https ${tls ? 'disable_redirects' : 'off'}
\t${tls ? 'local_certs\n\tskip_install_trust' : ''}
\tservers {
\t\tprotocols ${protocols}
\t}
}
${tls ? `https://localhost:${listen}` : `http://:${listen}`} {
\t${bind ? `bind ${bind}` : ''}
\t${tls ? 'tls internal' : ''}
\treverse_proxy ${upstreams.join(' ')} {
\t\tlb_policy round_robin
\t\tlb_try_duration 2s
\t\tfail_duration 5s
\t\thealth_uri /healthz
\t\thealth_interval 250ms
\t\thealth_timeout 1s
\t}
}
`;
}

/**
 * On Linux, a second `-p` that publishes `listen` on the Docker bridge's gateway address as well, for a Caddy that
 * another container must reach (`bridge: true`). A front that is itself a container (nginx from its image,
 * startNginx) reaches Caddy at host.docker.internal, which is that address; a port published on 127.0.0.1 only is
 * refused there (Docker Desktop forwards it, plain Linux Docker does not), and the cache tests ended with "did not
 * become healthy". The gateway address is reachable from this machine and its containers only. Nothing is added
 * off Linux, or when the address cannot be read. Not the default: the E2E suite in cluster mode starts many
 * fronts beside servers that listen on every address, and a second published address collides with them.
 */
function bridgePublish(listen) {
  if (process.platform !== 'linux') return [];
  try {
    const gateway = execFileSync('docker', ['network', 'inspect', 'bridge', '-f', '{{range .IPAM.Config}}{{.Gateway}} {{end}}'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim().split(/\s+/)[0];
    return /^\d{1,3}(\.\d{1,3}){3}$/.test(gateway ?? '') ? ['-p', `${gateway}:${listen}:${listen}`] : [];
  } catch {
    return [];
  }
}

/**
 * Starts Caddy listening on `listen` in front of `nodePorts`. Returns { stop(), kind }.
 * tls: HTTPS with Caddy's internal CA and HTTP/2 (the bench); otherwise plain HTTP/1.1 on loopback
 * (the E2E: browsers reject the internal CA unless told otherwise).
 * `hostNetwork` (the Docker image on Linux; a `caddy` binary is on this machine's network already): the container
 * shares this machine's network (`--network host`) and reaches the nodes on 127.0.0.1, instead of joining Docker's
 * bridge. A bridged container gets a network interface on this machine. When that interface's address becomes
 * usable (a second or two after the start) and when it is removed, Chromium takes it as a change of network and
 * fails every request that is waiting for a connection with net::ERR_NETWORK_CHANGED, in every browser on the
 * machine. For a caller that starts fronts while pages are loading: the E2E suite in cluster mode, four workers,
 * one front per host (tests/e2e/luxel-host.mjs). Not the default: tests/cluster and the bench keep the bridge
 * they were measured with.
 */
export function startCaddy({ listen, nodePorts, tls = false, protocols = 'h1 h2', bridge = false, hostNetwork = false }) {
  const binary = process.env.CADDY_BIN ?? which('caddy');
  const dir = mkdtempSync(join(tmpdir(), 'luxel-caddy-'));
  const file = join(dir, 'Caddyfile');
  if (binary) {
    writeFileSync(file, caddyfile({ listen, upstreams: nodePorts.map((p) => `127.0.0.1:${p}`), tls, protocols }));
    const child = spawn(binary, ['run', '--config', file, '--adapter', 'caddyfile'], { stdio: ['ignore', 'ignore', 'ignore'], env: { ...process.env, XDG_DATA_HOME: dir, XDG_CONFIG_HOME: dir } });
    return { kind: `binary ${binary}`, stop: () => child.kill('SIGTERM') };
  }
  // `hostNetwork` on Linux: the container uses this machine's network, as a `caddy` binary would, and listens on
  // loopback only (on every address with `bridge`, for a front in another container).
  const shared = hostNetwork && process.platform === 'linux';
  writeFileSync(file, caddyfile({ listen, upstreams: nodePorts.map((p) => `${shared ? '127.0.0.1' : 'host.docker.internal'}:${p}`), tls, protocols, ...(shared && !bridge ? { bind: '127.0.0.1' } : {}) }));
  const name = `luxel-caddy-${listen}-${process.pid}`;
  const network = shared ? ['--network', 'host'] : ['--add-host', 'host.docker.internal:host-gateway', '-p', `127.0.0.1:${listen}:${listen}`, ...(bridge ? bridgePublish(listen) : [])];
  execFileSync('docker', ['run', '-d', '--rm', '--name', name, ...network, '-v', `${file}:/etc/caddy/Caddyfile:ro`, 'caddy:2-alpine'], { stdio: 'ignore' });
  return {
    kind: shared ? 'docker caddy:2-alpine (host network)' : 'docker caddy:2-alpine',
    stop: () => {
      try {
        execFileSync('docker', ['rm', '-f', name], { stdio: 'ignore' });
      } catch {}
    },
  };
}

/**
 * One set of 16 vCPUs per node on a machine that has them (the benchmark machine); on a smaller one (a CI runner,
 * a laptop) the nodes are not pinned: `taskset -c 16-31` fails where those CPUs do not exist and the node never starts.
 */
const DEFAULT_CPU_SETS = availableParallelism() >= 48 ? ['0-15', '16-31', '32-47'] : [undefined];

/**
 * A cluster: `nodes` luxel-host processes (ports listen+offset…) behind Caddy on `listen`.
 * Returns { origin, nodes: [{ port, child, requests }], restart(i, env), kill(i), stop() }.
 * `requests` counts the requests each node served (its access log), to show the spread.
 * `nodePorts`: the port of each node, for a caller with a port plan of its own (the E2E suite: tests/e2e/ports.mjs).
 * Otherwise node i listens on `nodePortBase + i × 1000`, by default `listen + 10000 + i × 1000`: tests/cluster and the
 * bench, whose fixed `listen` (11861 to 12908) keeps every node below the ephemeral range (32768 and up).
 * `onNodeLine(port, line)`: every line a node prints on its standard output (its access log), for a caller that keeps it.
 * `hostNetwork`: see startCaddy.
 */
export async function startCluster({ listen, env, nodes = 3, tls = false, nodePortBase = listen + 10_000, nodePorts, cpuSets = DEFAULT_CPU_SETS, config, deployment, bridge = false, hostNetwork = false, onNodeLine }) {
  // Sprint 9: the rate limit is shared too (ADR-040), and the nodes are declared (production checks).
  // A graceful stop keeps serving 1 s with /healthz at 503: Caddy's health check (every 250 ms) takes
  // the node out first (Sprint 9, H-RESTART).
  const clusterEnv = { LUXEL_SESSION_STORE: 'postgres', LUXEL_RATE_STORE: 'postgres', LUXEL_NODES: String(nodes), LUXEL_SHUTDOWN_DELAY_MS: '1000', LUXEL_ACCESS_LOG: '1', ...env };
  const list = [];
  const launch = (i, extra = {}) => {
    const node = list[i] ?? { port: nodePorts?.[i] ?? nodePortBase + i * 1000, requests: 0 };
    node.child = startNode({ port: node.port, config, deployment, env: { ...clusterEnv, ...extra }, cpus: cpuSets[i % cpuSets.length], onLine: (line) => {
        if (line.includes('"msg":"luxel.access"')) node.requests += 1;
        onNodeLine?.(node.port, line);
      },
    });
    list[i] = node;
    return node;
  };
  const stopNode = (node, signal = 'SIGKILL') =>
    new Promise((resolve) => {
      if (!node.child || node.child.exitCode !== null || node.child.signalCode !== null) return resolve();
      node.child.once('exit', resolve);
      node.child.kill(signal);
    });
  for (let i = 0; i < nodes; i += 1) launch(i);
  const origin = tls ? `https://localhost:${listen}` : `http://127.0.0.1:${listen}`;
  let caddy;
  try {
    // The first node migrates the shared schema; the others wait for it.
    for (const node of list) await waitHealthy(`http://127.0.0.1:${node.port}`);
    caddy = startCaddy({ listen, nodePorts: list.map((n) => n.port), tls, bridge, hostNetwork });
    await waitHealthy(origin);
  } catch (error) {
    // A cluster that does not start leaves nothing running. Without this, the nodes that did start (two of
    // three when one port was taken) outlived the run, and the next run of the same spec found their ports held.
    caddy?.stop();
    await Promise.all(list.map((n) => stopNode(n)));
    throw error;
  }
  return {
    origin,
    caddy: caddy.kind,
    nodes: list,
    /** Kills node i (SIGKILL: no clean shutdown, like a crash). */
    kill: (i) => stopNode(list[i]),
    /**
     * Restarts node i with extra environment (e.g. new view keys), and waits for it. Sprint 9:
     * `graceful` stops it with SIGTERM (a deploy: requests in flight finish) instead of SIGKILL.
     */
    async restart(i, extra = {}, { graceful = false } = {}) {
      await stopNode(list[i], graceful ? 'SIGTERM' : 'SIGKILL');
      launch(i, extra);
      await waitHealthy(`http://127.0.0.1:${list[i].port}`);
    },
    async stop() {
      caddy.stop();
      await Promise.all(list.map((n) => stopNode(n)));
    },
  };
}

/**
 * Sprint 8, Step 8 (SEC-CACHE): a shared cache in front of `upstreamPort` (the cluster's Caddy):
 * nginx with proxy_cache, the default cache key (scheme, host, URI: no cookie, as a CDN keys).
 * `mode`:
 *   correct               — standard behaviour: honours Cache-Control, Expires, Set-Cookie, Vary;
 *   ignore-cache-control  — misconfigured: ignores Cache-Control and Expires, caches every 200 for 10 min
 *                           (still honours Vary and Set-Cookie);
 *   ignore-all            — misconfigured: also ignores Vary and Set-Cookie.
 * Every answer carries X-Cache-Status (HIT, MISS, BYPASS, EXPIRED…). nginx runs from NGINX_BIN, or
 * `nginx` on the PATH, or the nginx:alpine Docker image.
 */
export function startNginx({ listen, upstreamPort, mode = 'correct' }) {
  const binary = process.env.NGINX_BIN ?? which('nginx');
  const dir = mkdtempSync(join(tmpdir(), 'luxel-nginx-'));
  const upstream = binary ? `127.0.0.1:${upstreamPort}` : `host.docker.internal:${upstreamPort}`;
  const cachePath = binary ? join(dir, 'cache') : '/var/cache/nginx/luxel';
  const misconfigured =
    mode === 'correct'
      ? ''
      : `proxy_ignore_headers Cache-Control Expires${mode === 'ignore-all' ? ' Set-Cookie Vary' : ''};\n      proxy_cache_valid 200 10m;`;
  // As root (the bench container), nginx's workers would drop to "nobody" and could not write the
  // cache and temp directories this harness creates (0700, owned by root): keep them as root.
  const asRoot = binary && typeof process.getuid === 'function' && process.getuid() === 0;
  const conf = `
${asRoot ? 'user root;' : ''}
worker_processes 1;
pid ${binary ? join(dir, 'nginx.pid') : '/tmp/nginx.pid'};
error_log ${binary ? join(dir, 'error.log') : '/dev/stderr'} warn;
events { worker_connections 256; }
http {
  access_log off;
  ${binary ? `client_body_temp_path ${dir}/body; proxy_temp_path ${dir}/proxy; fastcgi_temp_path ${dir}/fcgi; uwsgi_temp_path ${dir}/uwsgi; scgi_temp_path ${dir}/scgi;` : ''}
  proxy_cache_path ${cachePath} levels=1:2 keys_zone=luxel:10m max_size=100m inactive=10m use_temp_path=off;
  server {
    listen ${listen};
    location / {
      proxy_pass http://${upstream};
      proxy_http_version 1.1;
      proxy_set_header Host $http_host;
      proxy_set_header Connection "";
      proxy_cache luxel;
      ${misconfigured}
      add_header X-Cache-Status $upstream_cache_status always;
    }
  }
}
`;
  const file = join(dir, 'nginx.conf');
  writeFileSync(file, conf);
  if (binary) {
    const child = spawn(binary, ['-c', file, '-p', dir, '-g', 'daemon off;'], { stdio: ['ignore', 'ignore', 'inherit'] });
    return { kind: `binary ${binary}`, config: conf, stop: () => child.kill('SIGTERM') };
  }
  const name = `luxel-nginx-${listen}-${process.pid}`;
  execFileSync('docker', ['run', '-d', '--rm', '--name', name, '--add-host', 'host.docker.internal:host-gateway', '-p', `127.0.0.1:${listen}:${listen}`, '-v', `${file}:/etc/nginx/nginx.conf:ro`, 'nginx:alpine'], { stdio: 'ignore' });
  return {
    kind: 'docker nginx:alpine',
    config: conf,
    stop: () => {
      try {
        execFileSync('docker', ['rm', '-f', name], { stdio: 'ignore' });
      } catch {}
    },
  };
}
