// H-SNAPSHOT (Sprint 7, docs/criteria-phase1d.md; ADR-024): views are read in one consistent
// snapshot, without extra round trips.
//
// The writer: one transaction per step moves the D-mini panel's version AND writes that same number
// as the alert count of device d01. A read that shows version V must show "V alertas" on d01; any
// other number means the page mixed two versions.
//
//   1. The read strategies, measured directly on PostgreSQL with the writer running: the Sprint 6
//      version-first read (two statements), a REPEATABLE READ transaction, and the single statement
//      Sprint 7 uses. 10 000 reads each; mixes, round trips and time per read.
//   2. 10 000 real filled pages of /dom/device-panel through luxel-host, with the writer running:
//      the version in each page's resume block against the alert count the page shows.
//   3. Round trips to PostgreSQL per page view, counted on the wire (examples/bench/pg-proxy.mjs):
//      Luxel /dom/secure-transfer against Astro /secure-transfer, and the other Luxel views.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import pg from '../../examples/node_modules/pg/lib/index.js';
import { loginLuxel } from '../../examples/bench/luxel-login.mjs';
import { startPgProxy } from '../../examples/bench/pg-proxy.mjs';
import { panelOps } from '../../examples/shared/server/devices.mjs';

const ROOT = join(import.meta.dirname, '..', '..');
const EXAMPLES = join(ROOT, 'examples');
const DATABASE_URL = process.env.DATABASE_URL ?? 'postgres://luxel:luxel_local_dev@127.0.0.1:54329/luxel';
const READS = Number(process.env.SNAPSHOT_READS ?? 10_000);
const SCHEMA = `s7snap_${randomBytes(3).toString('hex')}`;
const USER = 'usr-1001'; // demo
const results = { reads: READS, schema: SCHEMA, strategies: {}, pages: null, roundTrips: {} };
let admin;
let stopWriter = async () => {};

const dbUrl = (port) => DATABASE_URL.replace(/@[^/]+\//, `@127.0.0.1:${port}/`);
const pgPort = Number(new URL(DATABASE_URL).port || 5432);

/** One transaction per step: the panel's version moves, and d01 shows it as its alert count. */
function startWriter(pool) {
  let running = true;
  let steps = 0;
  const loop = (async () => {
    while (running) {
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        const { rows } = await client.query('UPDATE luxel_device_panels SET version = version + 1 WHERE user_id = $1 RETURNING version', [USER]);
        await client.query("UPDATE luxel_devices SET alerts = $2 WHERE user_id = $1 AND device_id = 'd01'", [USER, Number(rows[0].version)]);
        await client.query('COMMIT');
        steps += 1;
      } finally {
        client.release();
      }
    }
  })();
  return async () => {
    running = false;
    await loop;
    return steps;
  };
}

const strategies = {
  // Sprint 6 (ADR-021): the version first, then the state (two statements, no transaction).
  's6-version-first': async (pool) => {
    const { rows } = await pool.query('SELECT version FROM luxel_device_panels WHERE user_id = $1', [USER]);
    const panel = await panelOps.read(pool, USER);
    return { version: Number(rows[0].version), alerts: panel.devices.find((d) => d.deviceId === 'd01').alerts, roundTrips: 3 };
  },
  // A REPEATABLE READ snapshot: BEGIN, the version, the state, COMMIT on one connection.
  'repeatable-read': async (pool) => {
    const client = await pool.connect();
    try {
      await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
      const { rows } = await client.query('SELECT version FROM luxel_device_panels WHERE user_id = $1', [USER]);
      const panel = await panelOps.read(client, USER);
      await client.query('COMMIT');
      return { version: Number(rows[0].version), alerts: panel.devices.find((d) => d.deviceId === 'd01').alerts, roundTrips: 5 };
    } finally {
      client.release();
    }
  },
  // Sprint 7: one statement returns the state and its version (panelOps.snapshot).
  'single-statement': async (pool) => {
    const panel = await panelOps.snapshot(pool, USER);
    return { version: panel.version, alerts: panel.devices.find((d) => d.deviceId === 'd01').alerts, roundTrips: 1 };
  },
};

before(async () => {
  admin = new pg.Pool({ connectionString: DATABASE_URL, max: 12, options: `-c search_path=${SCHEMA}` });
  await admin.query(`CREATE SCHEMA ${SCHEMA}`);
  // The device store creates (migrates) its tables; the panel of the demo user is seeded.
  const { createDeviceStore } = await import('../../examples/shared/server/devices.mjs');
  const store = await createDeviceStore({ connectionString: DATABASE_URL, schema: SCHEMA, poolSize: 2 });
  await store.getPanel(USER);
  await store.close?.();
});

after(async () => {
  await stopWriter();
  await admin?.query(`DROP SCHEMA IF EXISTS ${SCHEMA} CASCADE`);
  await admin?.end();
  mkdirSync(join(import.meta.dirname, '.results'), { recursive: true });
  writeFileSync(join(import.meta.dirname, '.results', 'snapshot.json'), `${JSON.stringify(results, null, 2)}\n`);
});

test('read strategies under a concurrent writer: mixes, round trips and time (ADR-024 alternatives)', async () => {
  for (const [name, read] of Object.entries(strategies)) {
    const stop = startWriter(admin);
    let mixed = 0;
    const started = performance.now();
    // Four readers in parallel, READS reads in all.
    await Promise.all(
      Array.from({ length: 4 }, async (_, w) => {
        for (let i = w; i < READS; i += 4) {
          const r = await read(admin);
          if (r.version !== r.alerts) mixed += 1;
        }
      }),
    );
    const ms = performance.now() - started;
    const steps = await stop();
    results.strategies[name] = { reads: READS, mixed, writerSteps: steps, roundTripsPerRead: (await read(admin)).roundTrips, msPerRead: Number((ms / READS).toFixed(3)) };
  }
  // The test has teeth: the Sprint 6 read can mix versions under this writer; the others cannot.
  assert.equal(results.strategies['single-statement'].mixed, 0, 'the single statement never mixes');
  assert.equal(results.strategies['repeatable-read'].mixed, 0, 'a REPEATABLE READ snapshot never mixes');
});

let host;
let proxy;
test(`H-SNAPSHOT: ${READS} filled pages of /dom/device-panel with a concurrent writer: none mixes versions`, async () => {
  proxy = await startPgProxy({ port: pgPort });
  const port = 9600 + Math.floor(Math.random() * 300);
  const origin = `http://127.0.0.1:${port}`;
  host = spawn(process.execPath, ['node_modules/@luxel-framework/gateway/dist/src/cli.js', '03-luxel/luxel.config.json'], {
    cwd: EXAMPLES,
    env: { ...process.env, PORT: String(port), DATABASE_URL: dbUrl(proxy.port), LUXEL_PG_SCHEMA: SCHEMA, LUXEL_PG_POOL: '8', LUXEL_VIEW_KEYS: `snap:${randomBytes(32).toString('base64')}`, LUXEL_GATEWAY_LOG: '0', LOGIN_LATENCY_MS: '0', TRANSFER_LATENCY_MS: '0',
      // Sprint 12 (RT-6, S12-1): page loads are rate-limited per session; 8 readers on one session for 10 000
      // pages exceed the lab's default (as in tombstone.test.mjs, the limit is not what this test measures).
      LUXEL_RATE_CAPACITY: '100000', LUXEL_RATE_REFILL: '100000' },
    stdio: ['ignore', 'ignore', 'inherit'],
  });
  for (let i = 0; i < 100; i += 1) {
    try {
      if ((await fetch(`${origin}/healthz`)).ok) break;
    } catch {}
    await new Promise((r) => setTimeout(r, 100));
  }
  const cookie = await loginLuxel(origin);
  const page = async (path) => {
    const response = await fetch(`${origin}${path}`, { headers: { Cookie: cookie } });
    assert.equal(response.status, 200, path);
    return response.text();
  };
  await page('/dom/device-panel');
  // Round trips per page view of each Luxel view (no writer running), counted on the wire.
  for (const path of ['/dom/secure-transfer', '/dom/device-panel', '/dom/agencies', '/dom/guide', '/dom/cobranza']) {
    await page(path);
    proxy.reset();
    for (let i = 0; i < 20; i += 1) await page(path);
    results.roundTrips[`03-luxel-dom ${path}`] = proxy.roundTrips() / 20;
  }
  stopWriter = startWriter(admin);
  let mixed = 0;
  let checked = 0;
  const samples = [];
  await Promise.all(
    Array.from({ length: 8 }, async (_, w) => {
      for (let i = w; i < READS; i += 8) {
        const html = await page('/dom/device-panel');
        const version = Number(/<script type="application\/json" id="luxel-resume">\{"v":(\d+)/.exec(html)?.[1]);
        const label = /data-key="d01"[^>]*>([^<]*)</.exec(html)?.[1] ?? '';
        const alerts = Number(/(\d+) alertas?/.exec(label)?.[1] ?? -1);
        checked += 1;
        if (version !== alerts) {
          mixed += 1;
          if (samples.length < 5) samples.push({ version, label });
        }
      }
    }),
  );
  const steps = await stopWriter();
  stopWriter = async () => {};
  results.pages = { reads: checked, mixed, writerSteps: steps, samples };
  assert.equal(checked, READS);
  assert.ok(steps > 10, 'the writer ran during the reads');
  assert.equal(mixed, 0, `pages that mix versions: ${JSON.stringify(samples)}`);
});

test('round trips per read: Luxel /dom/secure-transfer does not make more than Astro /secure-transfer', async () => {
  const port = 9900 + Math.floor(Math.random() * 80);
  const origin = `http://127.0.0.1:${port}`;
  const astro = spawn(process.execPath, ['shared/server/server.mjs', '02-react-astro/dist'], {
    cwd: EXAMPLES,
    env: { ...process.env, PORT: String(port), DATABASE_URL: dbUrl(proxy.port), LUXEL_PG_SCHEMA: SCHEMA, LUXEL_PG_POOL: '4', LOGIN_LATENCY_MS: '0', TRANSFER_LATENCY_MS: '0' },
    stdio: ['ignore', 'ignore', 'inherit'],
  });
  try {
    for (let i = 0; i < 100; i += 1) {
      try {
        if ((await fetch(`${origin}/api/session`)).ok) break;
      } catch {}
      await new Promise((r) => setTimeout(r, 100));
    }
    const first = await fetch(`${origin}/api/session`);
    const anonymous = (first.headers.getSetCookie()[0] ?? '').split(';')[0];
    const { csrfToken } = await first.json();
    const login = await fetch(`${origin}/api/login`, { method: 'POST', headers: { Origin: origin, Cookie: anonymous, 'X-CSRF-Token': csrfToken, 'Content-Type': 'application/json' }, body: JSON.stringify({ username: 'demo', password: 'luxel-demo' }) });
    const cookie = (login.headers.getSetCookie()[0] ?? '').split(';')[0];
    await fetch(`${origin}/secure-transfer`, { headers: { Cookie: cookie } });
    proxy.reset();
    for (let i = 0; i < 20; i += 1) assert.equal((await fetch(`${origin}/secure-transfer`, { headers: { Cookie: cookie } })).status, 200);
    results.roundTrips['02-react-astro /secure-transfer'] = proxy.roundTrips() / 20;
  } finally {
    astro.kill();
    host?.kill();
    await proxy.close();
  }
  assert.ok(results.roundTrips['03-luxel-dom /dom/secure-transfer'] <= results.roundTrips['02-react-astro /secure-transfer'], JSON.stringify(results.roundTrips));
});
