// ADR-072 (0.3.0), in a browser, behind a front: a read whose answer arrives in parts, served through TLS by
// the proxies an operator puts in front of luxel-host. Opt-in (LUXEL_E2E_FRONTS=1, `npm run test:e2e:fronts`):
// it needs Docker (caddy:2-alpine, nginx:alpine), openssl and, for the cluster, PostgreSQL (DATABASE_URL).
//
//   caddy            one host behind Caddy (TLS, its default reverse_proxy): the parts arrive as they are written
//   nginx            one host behind nginx (TLS, default proxy_buffering): the host's `X-Accel-Buffering: no`
//                    turns the buffering off for this response
//   nginx, buffered  nginx told to ignore that header: a front that holds the whole body. The answer is still
//                    correct and complete; only "settled first" is lost (everything is painted at the end)
//   cluster          three hosts behind Caddy, round-robin, no affinity, sessions in PostgreSQL: the page comes
//                    from one node and the read is answered by another; each part's session check reads the store
//
// Every front is HTTPS, so the three engines run it: WebKit stores no Secure cookie for http://127.0.0.1
// (tests/browsers/static-login.spec.mjs), which is why parts.spec.mjs, on plain HTTP, cannot run in WebKit.
// The screen keeps no count: any node gives the same answer.
import { execFileSync, spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { request } from 'node:https';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from '@playwright/test';
import pg from '../../examples/node_modules/pg/lib/index.js';
import { startCaddy, startNode } from '../cluster/infra.mjs';
import { HOST, luxel, screenApp } from '../helpers/screen-app.mjs';
import { port } from './ports.mjs';

const ENABLED = process.env.LUXEL_E2E_FRONTS === '1';
const DATABASE_URL = process.env.DATABASE_URL ?? 'postgres://luxel:luxel_local_dev@127.0.0.1:54329/luxel';
const SCHEMA = `fronts_${randomBytes(3).toString('hex')}`;
const NODE = port(141);
const CADDY = port(142);
const NGINX = port(143);
const NGINX_BUFFERED = port(144);
const CLUSTER = port(145);
const CLUSTER_NODES = [port(146), port(147), port(148)];
const DELAY = 700;
const KEYS = `fronts:${randomBytes(32).toString('base64')}`;
let app;
let tls;
const stops = [];
const served = [0, 0, 0];
// For each read the cluster answered: the node that served its page and the node that answered it.
const crossed = [];
let pageNode;

const BOARD = `import { anyone, collection, screen, text } from '@luxel-framework/server/screen';
import { Action, Collection, Status, Text, View } from '@luxel-framework/ui';
const s = screen({ state: { line: text(), total: text(), saved: text(), rows: collection({ key: 'id', fields: { label: text() } }) } });
const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
export default s.define({
  subject: 'none',
  lockScope: 'view',
  load: s.load(anyone(), async (ctx) => ctx.snapshot(1, { line: 'loaded', total: 'none yet', saved: 'never', rows: [] })),
  events: {
    refresh: s.event({ policy: anyone({ effect: 'read' }) }, async (_input, ctx) =>
      ctx.update({
        line: 'settled',
        total: wait(${DELAY}).then(() => 'the total'),
        rows: wait(${DELAY * 2}).then(() => [{ id: 'r1', label: 'the row' }]),
      })),
    quick: s.event({ policy: anyone({ effect: 'read' }) }, async (_input, ctx) => ctx.update({ line: 'quick', total: 'quick total' })),
    broken: s.event({ policy: anyone({ effect: 'read' }) }, async (_input, ctx) =>
      ctx.update({ line: 'settled before a failure', total: wait(300).then(() => { throw new Error('source down'); }) })),
    save: s.event({ policy: anyone({ effect: 'write' }), target: 'own' }, async (_input, ctx) => ctx.update({ saved: 'saved' })),
  },
  view: ({ state, events }) => (
    <View title="Board" dataClass="public">
      <Text id="line" bind={state.line} />
      <Text id="total" bind={state.total} />
      <Text id="saved" bind={state.saved} />
      <Collection bind={state.rows} maxItems={5} label="Rows">
        {(row) => <Text>{row.label}</Text>}
      </Collection>
      <Action id="refresh" event={events.refresh} status="result" busyLabel="Refreshing…">Refresh</Action>
      <Action id="quick" event={events.quick} status="result">Quick</Action>
      <Action id="broken" event={events.broken} status="result">Broken</Action>
      <Action id="save" event={events.save} status="result">Save</Action>
      <Status id="result" />
    </View>
  ),
});
`;

/** Waits for `/healthz` through a front whose certificate no trust store knows. */
async function healthy(origin) {
  for (let i = 0; i < 300; i += 1) {
    const ok = await new Promise((resolve) => {
      const req = request(`${origin}/healthz`, { rejectUnauthorized: false }, (res) => {
        res.resume();
        resolve(res.statusCode === 200);
      });
      req.on('error', () => resolve(false));
      req.end();
    });
    if (ok) return;
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error(`${origin} did not become healthy`);
}

async function direct(listen) {
  for (let i = 0; i < 300; i += 1) {
    try {
      if ((await fetch(`http://127.0.0.1:${listen}/healthz`)).ok) return;
    } catch {}
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error('host did not start');
}

/** nginx (Docker) with TLS in front of one host. `buffered`: it ignores the host's `X-Accel-Buffering: no`. */
function startNginx({ listen, upstream, buffered }) {
  const dir = mkdtempSync(join(tmpdir(), 'luxel-fronts-nginx-'));
  writeFileSync(
    join(dir, 'nginx.conf'),
    `worker_processes 1;
pid /tmp/nginx.pid;
events { worker_connections 64; }
http {
  access_log off;
  server {
    listen ${listen} ssl;
    ssl_certificate /etc/nginx/tls/cert.pem;
    ssl_certificate_key /etc/nginx/tls/key.pem;
    location / {
      proxy_pass http://host.docker.internal:${upstream};
      proxy_http_version 1.1;
      proxy_set_header Host $http_host;
      proxy_set_header X-Forwarded-Proto https;
      proxy_set_header Connection "";
      ${buffered ? 'proxy_buffering on;\n      proxy_ignore_headers X-Accel-Buffering;' : ''}
    }
  }
}
`,
  );
  const name = `luxel-fronts-nginx-${listen}-${process.pid}`;
  execFileSync('docker', ['run', '-d', '--rm', '--name', name, '--add-host', 'host.docker.internal:host-gateway', '-p', `127.0.0.1:${listen}:${listen}`, '-v', `${join(dir, 'nginx.conf')}:/etc/nginx/nginx.conf:ro`, '-v', `${tls}:/etc/nginx/tls:ro`, 'nginx:alpine'], { stdio: 'ignore' });
  stops.push(() => {
    try {
      execFileSync('docker', ['rm', '-f', name], { stdio: 'ignore' });
    } catch {}
    rmSync(dir, { recursive: true, force: true });
  });
}

test.describe('answers in parts behind a front', () => {
  test.skip(!ENABLED, 'opt-in: LUXEL_E2E_FRONTS=1 (needs Docker, openssl and PostgreSQL)');
  test.describe.configure({ mode: 'serial' });

  test.beforeAll(async () => {
    test.setTimeout(180_000);
    app = screenApp({ build: false });
    writeFileSync(join(app.dir, 'src', 'screens', 'board.screen.tsx'), BOARD);
    // The cluster's nodes share the sessions (docs/guide/sessions.md); the single host keeps them in memory.
    const bindings = join(app.dir, 'server', 'bindings.mjs');
    const memory = 'export const sessionStore = createMemorySessionStore();';
    const source = readFileSync(bindings, 'utf8');
    if (!source.includes(memory)) throw new Error('the fixture app no longer declares its session store as this spec expects');
    writeFileSync(
      bindings,
      `import pg from ${JSON.stringify(join(import.meta.dirname, '..', '..', 'examples', 'node_modules', 'pg', 'lib', 'index.js'))};
import { createPgSessionStore } from '@luxel-framework/postgres';
${source.replace(memory, "export const sessionStore = process.env.FRONTS_PG === '1' ? createPgSessionStore({ pool: new pg.Pool({ connectionString: process.env.DATABASE_URL, max: 5, options: '-c search_path=' + process.env.LUXEL_PG_SCHEMA }) }) : createMemorySessionStore();")}`,
    );
    const built = luxel(['build'], app.dir);
    if (built.status !== 0) throw new Error(`luxel build failed:\n${built.stdout}\n${built.stderr}`);
    const db = new pg.Client({ connectionString: DATABASE_URL });
    await db.connect();
    await db.query(`CREATE SCHEMA IF NOT EXISTS ${SCHEMA}`);
    await db.end();
    // A certificate for the nginx fronts (Caddy makes its own): two days, this loopback address only.
    tls = mkdtempSync(join(tmpdir(), 'luxel-fronts-tls-'));
    execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '2', '-subj', '/CN=127.0.0.1', '-addext', 'subjectAltName=IP:127.0.0.1', '-keyout', join(tls, 'key.pem'), '-out', join(tls, 'cert.pem')], { stdio: 'ignore' });
    execFileSync('chmod', ['-R', 'a+rX', tls]);
    const { LUXEL_ENV: _unset, ...env } = process.env;
    const base = { ...env, LUXEL_VIEW_KEYS: KEYS, LUXEL_GATEWAY_LOG: '0' };
    const config = join(app.dir, 'luxel.config.json');
    // One host for the three single-host fronts.
    const single = spawn(process.execPath, [HOST, config], { cwd: app.dir, env: { ...base, PORT: String(NODE) }, stdio: ['ignore', 'ignore', 'inherit'] });
    stops.push(() => single.kill());
    await direct(NODE);
    stops.push(startCaddy({ listen: CADDY, nodePorts: [NODE], tls: true }).stop);
    startNginx({ listen: NGINX, upstream: NODE, buffered: false });
    startNginx({ listen: NGINX_BUFFERED, upstream: NODE, buffered: true });
    // Three hosts that share the sessions.
    CLUSTER_NODES.forEach((listen, i) => {
      const child = startNode({
        port: listen,
        deployment: { args: [HOST, config], dir: app.dir, env: { ...base, FRONTS_PG: '1', DATABASE_URL, LUXEL_PG_SCHEMA: SCHEMA, LUXEL_ACCESS_LOG: '1' } },
        onLine: (line) => {
          if (!line.includes('"msg":"luxel.access"')) return;
          if (line.includes('"route":"/dom/board"')) pageNode = i;
          if (line.includes('"route":"/_luxel/event"') && line.includes('"status":200')) {
            served[i] += 1;
            crossed.push([pageNode, i]);
          }
        },
      });
      stops.push(() => child.kill('SIGKILL'));
    });
    for (const listen of CLUSTER_NODES) await direct(listen);
    stops.push(startCaddy({ listen: CLUSTER, nodePorts: CLUSTER_NODES, tls: true }).stop);
    await Promise.all([healthy(`https://localhost:${CADDY}`), healthy(`https://127.0.0.1:${NGINX}`), healthy(`https://127.0.0.1:${NGINX_BUFFERED}`), healthy(`https://localhost:${CLUSTER}`)]);
    // The containers' network interfaces are still being set up for a moment after they answer; Chromium
    // ends the requests in flight when the machine's interfaces change (ERR_NETWORK_CHANGED).
    await new Promise((r) => setTimeout(r, 3000));
  });

  test.afterAll(async () => {
    for (const stop of stops.reverse()) stop();
    app?.remove();
    if (tls) rmSync(tls, { recursive: true, force: true });
    const db = new pg.Client({ connectionString: DATABASE_URL });
    try {
      await db.connect();
      await db.query(`DROP SCHEMA IF EXISTS ${SCHEMA} CASCADE`);
    } catch {
    } finally {
      await db.end().catch(() => {});
    }
  });

  /** The board through `origin`, mounted, with its event requests and their responses recorded. */
  async function board(browser, origin) {
    const context = await browser.newContext({ ignoreHTTPSErrors: true });
    const page = await context.newPage();
    const sent = [];
    const answered = [];
    const isEvent = (url) => new URL(url).pathname === '/_luxel/event';
    page.on('request', (r) => {
      if (isEvent(r.url())) sent.push(r);
    });
    page.on('response', (r) => {
      if (isEvent(r.url())) answered.push(r);
    });
    await page.goto(`${origin}/dom/board`);
    await expect(page.locator('[data-luxel-context]').first()).toHaveAttribute('data-luxel-phase', 'mounted');
    const zone = (id) => page.locator(`[data-zone="${id}"]:not([data-key])`);
    const button = (name) => page.getByRole('button', { name });
    return { page, context, sent, answered, zone, button, list: page.getByRole('group', { name: 'Rows' }) };
  }

  /** The end of a read in parts, however its lines travelled: every value painted, nothing busy, one request. */
  async function complete(b) {
    await expect(b.list.getByText('the row')).toBeVisible();
    await expect(b.zone('line')).toHaveText('settled');
    await expect(b.zone('total')).toHaveText('the total');
    await expect(b.page.locator('[aria-busy="true"]')).toHaveCount(0);
    await expect(b.zone('result')).toHaveText('');
    expect(b.sent.length).toBe(1);
    expect(b.answered[0].status()).toBe(200);
    const headers = b.answered[0].headers();
    expect(headers['content-type']).toMatch(/^application\/x-ndjson/);
    expect(headers['x-luxel-parts']).toBe('2');
    expect(headers['content-encoding']).toBeUndefined();
    return b.page.evaluate(() => performance.getEntriesByName('luxel-parts').map((entry) => Math.round(entry.duration)));
  }

  /** Settled first: the settled value before the first pending one, each pending value when it arrives. */
  async function settledFirst(browser, browserName, origin, front, before = 0) {
    const b = await board(browser, origin);
    // Requests that move the round-robin on, so that the read does not always land on the same node.
    for (let i = 0; i < before; i += 1) expect((await b.context.request.get(`${origin}/healthz`)).status()).toBe(200);
    const pressed = Date.now();
    await b.button('Refresh').click();
    await expect(b.zone('line')).toHaveText('settled');
    const settledAt = Date.now() - pressed;
    await expect(b.zone('total')).toHaveText('');
    await expect(b.zone('total')).toHaveAttribute('aria-busy', 'true');
    await expect(b.list).toHaveAttribute('aria-busy', 'true');
    await expect(b.zone('total')).toHaveText('the total');
    const totalAt = Date.now() - pressed;
    await expect(b.list).toHaveAttribute('aria-busy', 'true');
    await expect(b.list.getByText('the row')).toHaveCount(0);
    const measures = await complete(b);
    const rowsAt = Date.now() - pressed;
    expect(settledAt, `the settled value did not wait for the pending ones (${settledAt} ms)`).toBeLessThan(DELAY);
    expect(totalAt).toBeGreaterThanOrEqual(DELAY - 50);
    expect(rowsAt).toBeGreaterThanOrEqual(DELAY * 2 - 50);
    expect(measures.length).toBe(1);
    expect(measures[0]).toBeGreaterThanOrEqual(DELAY);
    console.log(`parts behind ${front} [${browserName}]: settled ${settledAt} ms, first part ${totalAt} ms, last part ${rowsAt} ms, measure ${measures[0]} ms`);
    await b.context.close();
  }

  test('caddy (TLS): settled first, each part as it is written', async ({ browser, browserName }) => {
    await settledFirst(browser, browserName, `https://localhost:${CADDY}`, 'caddy');
  });

  test('caddy (TLS): a part that fails, a write while a part is pending, a newer read', async ({ browser }) => {
    const origin = `https://localhost:${CADDY}`;
    let b = await board(browser, origin);
    await b.button('Broken').click();
    await expect(b.zone('line')).toHaveText('settled before a failure');
    await expect(b.zone('result')).toHaveText('Error interno.');
    await expect(b.zone('total')).toHaveText('');
    await expect(b.page.locator('[aria-busy="true"]')).toHaveCount(0);
    await b.context.close();
    b = await board(browser, origin);
    await b.button('Refresh').click();
    await expect(b.zone('total')).toHaveAttribute('aria-busy', 'true');
    await b.button('Save').click();
    await expect(b.zone('saved')).toHaveText('saved');
    await expect(b.zone('total')).toHaveText('the total');
    await expect(b.list.getByText('the row')).toBeVisible();
    await expect(b.page.locator('[aria-busy="true"]')).toHaveCount(0);
    expect(b.sent.length, 'read, write, read again').toBe(3);
    await b.context.close();
    b = await board(browser, origin);
    await b.button('Refresh').click();
    await expect(b.zone('total')).toHaveAttribute('aria-busy', 'true');
    await b.button('Quick').click();
    await expect(b.zone('line')).toHaveText('quick');
    await expect(b.zone('total')).toHaveText('quick total');
    await b.page.waitForTimeout(DELAY * 2 + 300);
    await expect(b.zone('total')).toHaveText('quick total');
    await expect(b.list.getByText('the row')).toHaveCount(0);
    await expect(b.page.locator('[aria-busy="true"]')).toHaveCount(0);
    await b.context.close();
  });

  test('nginx (TLS, default buffering): X-Accel-Buffering: no keeps settled first', async ({ browser, browserName }) => {
    await settledFirst(browser, browserName, `https://127.0.0.1:${NGINX}`, 'nginx');
  });

  test('nginx that ignores X-Accel-Buffering and buffers: the answer is whole and correct, only later', async ({ browser, browserName }) => {
    const b = await board(browser, `https://127.0.0.1:${NGINX_BUFFERED}`);
    const pressed = Date.now();
    await b.button('Refresh').click();
    await expect(b.zone('line')).toHaveText('settled');
    const settledAt = Date.now() - pressed;
    const measures = await complete(b);
    const rowsAt = Date.now() - pressed;
    expect(rowsAt).toBeGreaterThanOrEqual(DELAY * 2 - 50);
    expect(measures.length).toBe(1);
    // What this front did is reported, not required: a front may hold the body or pass it on.
    console.log(`parts behind nginx, buffered [${browserName}]: settled ${settledAt} ms, last part ${rowsAt} ms, measure ${measures[0]} ms (${settledAt >= DELAY ? 'held: settled first was lost' : 'passed on as written'})`);
    test.info().annotations.push({ type: 'buffered front', description: `settled ${settledAt} ms, last ${rowsAt} ms, measure ${measures[0]} ms` });
    await b.context.close();
  });

  test('cluster: three hosts, no affinity, sessions in PostgreSQL: settled first whichever node answers', async ({ browser, browserName }) => {
    const origin = `https://localhost:${CLUSTER}`;
    // Three presses in three pages, each after one more request: round-robin sends the reads to different nodes.
    for (let i = 0; i < 3; i += 1) await settledFirst(browser, browserName, origin, `the cluster, press ${i + 1}`, i);
    console.log(`parts behind the cluster [${browserName}]: reads answered per node ${JSON.stringify(served)}, [page node, read node] ${JSON.stringify(crossed)}`);
    expect(served.filter((n) => n > 0).length, `reads per node ${JSON.stringify(served)}`).toBeGreaterThanOrEqual(2);
    expect(crossed.some(([page, read]) => page !== read), 'a read was answered by a node that did not serve its page').toBe(true);
  });
});
