// Sprint 10 (ADR-047): 'A2' is Scenario A's second transfer of the page (H-WIRE-A v2 on HTTP/2).
// Sprint 9 (H-READ-H2, ADR-045): the C2 operations are the same reads as the page's second request
// (a first read is done, not measured); Luxel's requests also record their body and event id bytes.
// Sprint 8, Step 9 (informative; ADR-036): bytes per operation behind Caddy, over TLS, with HTTP/2
// (HPACK header compression) and, for comparison, with HTTP/1.1 — counted ON THE WIRE by a TCP
// byte counter between the browser and Caddy (TLS records, HTTP/2 frames and compressed headers
// included: what a network would carry).
//
//   Scenario A      a valid transfer (Luxel DOM and every baseline)
//   Sprint 7 views  add a line, recalculate a line, paginate, update the chart (Luxel DOM)
//   Scenario B      a refresh without change and one after a change (every implementation)
//   Scenario C      change page, search, sort (every implementation)
//
// Each implementation runs alone (one server, one Caddy, one counter). An operation's bytes are
// those that cross the counter from the action until the wire has been quiet for 400 ms.
//   node bench/h2-bytes.mjs [--runs 5] [--out bench/results/sprint8/h2-bytes.json]
import { loginLuxel } from './luxel-login.mjs';
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { createServer, connect } from 'node:net';
import { createHash } from 'node:crypto';
import tls from 'node:tls';
import { dirname, join } from 'node:path';
import { parseArgs } from 'node:util';
import { chromium } from '@playwright/test';
import pg from 'pg';
import { startCaddy, waitHealthy } from '../../tests/cluster/infra.mjs';
import { ledgerOps } from '../shared/server/ledger.mjs';

const { values } = parseArgs({ options: { runs: { type: 'string', default: '5' }, out: { type: 'string' }, only: { type: 'string' } } });
const RUNS = Number(values.runs);
const EXAMPLES = join(import.meta.dirname, '..');
const DATABASE_URL = process.env.DATABASE_URL ?? 'postgres://luxel:luxel_local_dev@127.0.0.1:54329/luxel';
const RUN = Date.now().toString(36);
const HOST = ['node_modules/@luxel-framework/gateway/dist/src/cli.js', '03-luxel/luxel.config.json'];
const IMPLS = [
  { name: '01-react-spa', args: ['shared/server/server.mjs', '01-react-spa/dist'] },
  { name: '02-react-astro-css', args: ['shared/server/server.mjs', '02-react-astro/dist-css'] },
  { name: '04-vanilla-css', args: ['shared/server/server.mjs', '04-vanilla/dist-css', '04-vanilla/routes-css.mjs'] },
  { name: '05-htmx-css', args: ['shared/server/server.mjs', '05-htmx/dist-css', '05-htmx/server/routes-css.mjs'] },
  { name: '03-luxel-dom', args: HOST, luxel: true },
].filter((i) => !values.only || values.only.split(',').includes(i.name));

/** A TCP relay that counts the bytes each way (TLS passes through untouched). */
function counter(listen, target) {
  const totals = { up: 0, down: 0, last: Date.now() };
  const server = createServer((client) => {
    const upstream = connect(target, '127.0.0.1');
    client.on('data', (b) => {
      totals.up += b.length;
      totals.last = Date.now();
      upstream.write(b);
    });
    upstream.on('data', (b) => {
      totals.down += b.length;
      totals.last = Date.now();
      client.write(b);
    });
    const close = () => {
      client.destroy();
      upstream.destroy();
    };
    client.on('close', close);
    upstream.on('close', close);
    client.on('error', close);
    upstream.on('error', close);
  });
  return new Promise((resolve) => server.listen(listen, () => resolve({ totals, close: () => server.close() })));
}
const quietWire = async (totals, ms = 400) => {
  while (Date.now() - totals.last < ms) await new Promise((r) => setTimeout(r, 50));
};

const label = (page, text) => page.getByLabel(text);
const button = (page, name) => page.getByRole('button', { name });
const recordChange = async (schema) => {
  const db = new pg.Client({ connectionString: DATABASE_URL, options: `-c search_path=${schema}` });
  await db.connect();
  await ledgerOps.record(db, 'usr-1001', { description: `H2 ${randomBytes(3).toString('hex')}`, category: 'Ocio', amountCents: -1_111 });
  await db.end();
};

/** The operations, per implementation family (the same person's actions). */
function operations(impl) {
  const prefix = impl.luxel ? '/dom' : '';
  const transfer = async (page) => {
    await label(page, 'Destinatario').fill('Proveedor H2');
    await label(page, 'Monto').fill('1.00');
    await button(page, 'Autorizar Pago').click();
  };
  const transferAgain = async (page) => {
    await label(page, 'Destinatario').fill('Proveedor H2 dos');
    await label(page, 'Monto').fill('1.00');
    await button(page, 'Autorizar Pago').click();
  };
  const ops = [
    { page: `${prefix}/secure-transfer`, name: 'A: a valid transfer', run: transfer },
    // Sprint 10 (H-WIRE-A v2, HTTP/2 informative; ADR-047): the page's SECOND transfer — a first one
    // is done, not measured, so HPACK has indexed the page's stable headers (Avt, CSRF, cookie).
    { page: `${prefix}/secure-transfer`, name: 'A2: a valid transfer', warm: transfer, run: transferAgain },
    { page: `${prefix}/dashboard`, name: 'B: refresh without change', run: () => new Promise((r) => setTimeout(r, 5_600)) },
    { page: `${prefix}/dashboard`, name: 'B: refresh with change', run: async (_p, ctx) => {
      await recordChange(ctx.schema);
      await new Promise((r) => setTimeout(r, 5_600));
    } },
    { page: `${prefix}/transactions`, name: 'C: change page', run: (p) => button(p, 'Siguiente').click() },
    { page: `${prefix}/transactions`, name: 'C: search', run: async (p) => {
      await label(p, 'Buscar').fill('metro');
      await button(p, 'Aplicar').click();
    } },
    { page: `${prefix}/transactions`, name: 'C: sort', run: async (p) => {
      await label(p, 'Orden').selectOption('amount-desc');
      await button(p, 'Aplicar').click();
    } },
    // Sprint 9 (H-READ-H2): the same reads as the page's SECOND request — a first read of the same
    // kind is done (not measured), so HPACK has already indexed the page's stable headers.
    { page: `${prefix}/transactions`, name: 'C2: change page', warm: (p) => button(p, 'Siguiente').click(), run: (p) => button(p, 'Siguiente').click() },
    { page: `${prefix}/transactions`, name: 'C2: search', warm: async (p) => {
      await label(p, 'Buscar').fill('metro');
      await button(p, 'Aplicar').click();
    }, run: async (p) => {
      await label(p, 'Buscar').fill('pago');
      await button(p, 'Aplicar').click();
    } },
    { page: `${prefix}/transactions`, name: 'C2: sort', warm: async (p) => {
      await label(p, 'Orden').selectOption('amount-desc');
      await button(p, 'Aplicar').click();
    }, run: async (p) => {
      await label(p, 'Orden').selectOption('amount-asc');
      await button(p, 'Aplicar').click();
    } },
  ];
  if (impl.luxel) {
    ops.push(
      { page: '/dom/guide', name: 'guide: add a line', run: (p) => p.locator('button[data-zone="add"]').click() },
      { page: '/dom/guide', name: 'guide: recalculate a line', run: async (p) => {
        const qty = p.locator('tbody tr').nth(0).locator('input');
        await qty.fill('7');
        await qty.blur();
      } },
      { page: '/dom/agencies', name: 'agencies: paginate', run: (p) => p.locator('.pager button').nth(1).click() },
      { page: '/dom/cobranza', name: 'cobranza: update the chart', run: (p) => p.locator('.pager button').first().click() },
    );
  }
  return ops;
}

async function login(origin, impl) {
  const cookie = (r) => (r.headers.getSetCookie()[0] ?? '').split(';')[0];
  if (impl.luxel) {
    // Sprint 9: the shared login speaks the host's protocol (0.7 token in the body, 0.8 in a header).
    return loginLuxel(origin);
  }
  const first = await fetch(`${origin}/api/session`);
  const { csrfToken } = await first.json();
  const r = await fetch(`${origin}/api/login`, { method: 'POST', headers: { Origin: origin, Cookie: cookie(first), 'X-CSRF-Token': csrfToken, 'Content-Type': 'application/json' }, body: JSON.stringify({ username: 'demo', password: 'luxel-demo' }) });
  return cookie(r);
}

process.env.NODE_TLS_REJECT_UNAUTHORIZED = '0'; // Caddy's internal CA, local only
/**
 * The SPKI hash of the certificate Caddy serves. Chromium is launched trusting it
 * (--ignore-certificate-errors-spki-list): with an untrusted certificate Chromium would not use its
 * HTTP cache, and the baselines' 304 revalidation (Scenario B) would never happen.
 */
const spkiOf = (port) =>
  new Promise((resolve, reject) => {
    const socket = tls.connect({ host: '127.0.0.1', port, servername: 'localhost', rejectUnauthorized: false }, () => {
      const der = socket.getPeerX509Certificate().publicKey.export({ type: 'spki', format: 'der' });
      socket.end();
      resolve(createHash('sha256').update(der).digest('base64'));
    });
    socket.on('error', reject);
  });
const probe = await chromium.launch();
const results = { meta: { runs: RUNS, date: new Date().toISOString(), chromium: probe.version() }, implementations: {} };
await probe.close();
let browser;
let base = 12_400;
for (const impl of IMPLS) {
  const port = base;
  const schema = `h2_${impl.name.replace(/-/g, '_')}_${RUN}`;
  const server = spawn(process.execPath, impl.args, {
    cwd: EXAMPLES,
    env: { ...process.env, PORT: String(port), DATABASE_URL, LUXEL_PG_SCHEMA: schema, LUXEL_PG_POOL: '4', LUXEL_VIEW_KEYS: `h2:${randomBytes(32).toString('base64')}`, LUXEL_GATEWAY_LOG: '0', LOGIN_LATENCY_MS: '0', TRANSFER_LATENCY_MS: '0' },
    stdio: ['ignore', 'ignore', 'inherit'],
  });
  await waitHealthy(`http://127.0.0.1:${port}`).catch(() => waitHealthy(`http://127.0.0.1:${port}`, { tries: 50 }));
  results.implementations[impl.name] = {};
  for (const protocol of ['h2', 'h1']) {
    const caddyPort = port + 1 + (protocol === 'h1' ? 10 : 0);
    const counterPort = caddyPort + 100;
    const caddy = startCaddy({ listen: caddyPort, nodePorts: [port], tls: true, protocols: protocol === 'h2' ? 'h1 h2' : 'h1' });
    const origin = `https://localhost:${counterPort}`;
    const relay = await counter(counterPort, caddyPort);
    await waitHealthy(origin);
    browser = await chromium.launch({ args: [`--ignore-certificate-errors-spki-list=${await spkiOf(caddyPort)}`] });
    const byOp = {};
    for (let run = 0; run < RUNS; run += 1) {
      for (const op of operations(impl)) {
        const [name, value] = (await login(origin, impl)).split(/=(.*)/s);
        const context = await browser.newContext();
        await context.addCookies([{ name, value, domain: 'localhost', path: '/', secure: true, httpOnly: true, sameSite: 'Strict' }]);
        const page = await context.newPage();
        await page.goto(`${origin}${op.page}`, { waitUntil: 'networkidle' });
        if (op.page.endsWith('/dashboard')) await new Promise((r) => setTimeout(r, 11_000)); // two refreshes (fill the cache)
        await page.waitForTimeout(300);
        if (op.warm) {
          await op.warm(page, { schema });
          await quietWire(relay.totals);
        }
        await quietWire(relay.totals);
        // Sprint 9: what the measured operation's request carries in its body (the event id's share).
        const bodies = [];
        const onRequest = (r) => {
          if (r.method() === 'POST' && r.url().endsWith('/_luxel/event')) bodies.push(r.postData() ?? '');
        };
        page.on('request', onRequest);
        const before = { up: relay.totals.up, down: relay.totals.down };
        await op.run(page, { schema });
        await quietWire(relay.totals);
        page.off('request', onRequest);
        const body = bodies[0];
        let eventIdBytes;
        try {
          // Sprint 11 (VSA 0.9): a read has no event id; [3] is then its state version (a number).
          const parsed = body ? JSON.parse(body) : undefined;
          eventIdBytes = parsed ? (typeof parsed[3] === 'string' ? Buffer.byteLength(JSON.stringify(parsed[3])) : 0) : undefined;
        } catch {}
        (byOp[op.name] ??= []).push({ up: relay.totals.up - before.up, down: relay.totals.down - before.down, ...(body ? { requestBodyBytes: Buffer.byteLength(body), eventIdBytes } : {}) });
        await context.close();
      }
    }
    const median = (xs) => [...xs].sort((a, b) => a - b)[Math.ceil(xs.length / 2) - 1];
    results.implementations[impl.name][protocol] = Object.fromEntries(Object.entries(byOp).map(([n, list]) => [n, { up: median(list.map((x) => x.up)), down: median(list.map((x) => x.down)), total: median(list.map((x) => x.up + x.down)), samples: list }]));
    await browser.close();
    relay.close();
    caddy.stop();
    console.log(impl.name, protocol, JSON.stringify(Object.fromEntries(Object.entries(results.implementations[impl.name][protocol]).map(([n, v]) => [n, v.total]))));
  }
  server.kill();
  const admin = new pg.Client({ connectionString: DATABASE_URL });
  await admin.connect();
  await admin.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
  await admin.end();
  base += 400;
}
if (values.out) {
  mkdirSync(dirname(values.out), { recursive: true });
  writeFileSync(values.out, JSON.stringify(results, null, 2));
}
