// Luxel 0.3.1 (ADR-072, "Measurement: the uncompressed first line"). An answer in parts is not compressed
// (ADR-072 decision 4). This measures what that costs for a read whose settled value is a list of N rows and
// whose one pending value arrives DELAY ms later:
//   - the bytes of line 1 as sent (uncompressed), against the same read answered whole (LUXEL_PARTS=0) with
//     Brotli 4 and gzip 6 (the host's rule for dynamic bodies), and line 1 itself compressed off-line;
//   - the time from the request to the last byte of line 1, against the time to the whole answer, direct on
//     loopback and through the repository's emulated 4G link (net-relay.mjs: 150 ms round trip, 1.6 Mbit/s down).
// It uses a copy of the screen fixture app (tests/fixtures/screen-app) with one added screen, the built
// luxel-host, and Chromium only to open a session and capture one real read request, which is then repeated
// from Node so that bytes and arrival times are read on the socket. No paint, no CPU throttling, no proxy.
//
//   node examples/bench/parts-first-line.mjs [--runs 5] [--delay 400] [--json out.json]
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { request } from 'node:http';
import { join } from 'node:path';
import { brotliCompressSync, gzipSync, constants as zlib } from 'node:zlib';
import { chromium } from '@playwright/test';
import { HOST, luxel, screenApp } from '../../tests/helpers/screen-app.mjs';
import { LINK_4G, startRelay } from './net-relay.mjs';

const arg = (name, fallback) => {
  const at = process.argv.indexOf(`--${name}`);
  return at > 0 ? process.argv[at + 1] : fallback;
};
const RUNS = Number(arg('runs', 5));
const DELAY = Number(arg('delay', 400));
const SIZES = [25, 100, 500];
const BASE = Number(arg('port', 47310));
const PORTS = { parts: BASE, whole: BASE + 1, relayParts: BASE + 2, relayWhole: BASE + 3 };

// One row is what a table row of an operations list looks like: an id, a name, a status, an amount as text.
const SCREEN = `import { anyone, collection, screen, text } from '@luxel-framework/server/screen';
import { Action, Collection, Row, Status, Text, View } from '@luxel-framework/ui';
const s = screen({ state: { total: text(), rows: collection({ key: 'id', fields: { name: text(), status: text(), amount: text() } }) } });
const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const STATUS = ['active', 'suspended', 'pending review', 'closed'];
const rows = (n: number) => Array.from({ length: n }, (_, i) => ({ id: 'row-' + String(i + 1).padStart(4, '0'), name: 'Account ' + (i * 7919 % 9973) + ' of branch ' + (i % 37), status: STATUS[i % 4] as string, amount: ((i * 104729) % 1000000 / 100).toFixed(2) }));
const read = (n: number) => s.event({ policy: anyone({ effect: 'read' }) }, async (_input, ctx) => ctx.update({ rows: rows(n), total: wait(${DELAY}).then(() => n + ' rows') }));
const settled = (n: number) => s.event({ policy: anyone({ effect: 'read' }) }, async (_input, ctx) => ctx.update({ rows: rows(n), total: 'not asked' }));
export default s.define({
  subject: 'none',
  lockScope: 'view',
  load: s.load(anyone(), async (ctx) => ctx.snapshot(1, { total: 'none yet', rows: [] })),
  events: { ${SIZES.map((n) => `r${n}: read(${n}), s${n}: settled(${n})`).join(', ')} },
  view: ({ state, events }) => (
    <View title="Rows" dataClass="public">
      <Text id="total" bind={state.total} />
      <Collection bind={state.rows} maxItems={${Math.max(...SIZES)}} label="Rows">
        {(row) => <Row><Text>{row.name}</Text><Text>{row.status}</Text><Text>{row.amount}</Text></Row>}
      </Collection>
${SIZES.map((n) => `      <Action id="r${n}" event={events.r${n}} status="result">Read ${n}</Action>\n      <Action id="s${n}" event={events.s${n}} status="result">Settled ${n}</Action>`).join('\n')}
      <Status id="result" />
    </View>
  ),
});
`;

const hosts = [];
async function start(app, listen, extra = {}) {
  const { LUXEL_ENV: _unset, ...env } = process.env;
  hosts.push(
    spawn(process.execPath, [HOST, join(app.dir, 'luxel.config.json')], {
      cwd: app.dir,
      env: { ...env, PORT: String(listen), LUXEL_VIEW_KEYS: `measure:${randomBytes(32).toString('base64')}`, LUXEL_GATEWAY_LOG: '0', ...extra },
      stdio: ['ignore', 'ignore', 'inherit'],
    }),
  );
  for (let i = 0; i < 300; i += 1) {
    try {
      if ((await fetch(`http://127.0.0.1:${listen}/healthz`)).ok) return;
    } catch {}
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error('host did not start');
}

/** Opens the page in Chromium, presses each read once and keeps the request it sent (headers and body). */
async function capture(browser, listen) {
  const context = await browser.newContext();
  const page = await context.newPage();
  await page.goto(`http://127.0.0.1:${listen}/dom/rows`);
  await page.locator('[data-luxel-context][data-luxel-phase="mounted"]').first().waitFor();
  const reads = {};
  for (const name of SIZES.flatMap((n) => [`Read ${n}`, `Settled ${n}`])) {
    const [sent] = await Promise.all([page.waitForRequest((r) => new URL(r.url()).pathname === '/_luxel/event'), page.getByRole('button', { name, exact: true }).click()]);
    const response = await sent.response();
    await response.finished();
    const headers = await sent.allHeaders();
    for (const name of Object.keys(headers)) if (name.startsWith(':') || name === 'content-length' || name === 'accept-encoding' || name === 'connection') delete headers[name];
    reads[name] = { headers, body: sent.postData() };
  }
  await context.close();
  return reads;
}

/** Repeats a captured read through `port`. Counts body bytes as they arrive on the socket (no decoding). */
function repeat(port, read, encoding) {
  return new Promise((resolve, reject) => {
    const started = performance.now();
    const r = request({ host: '127.0.0.1', port, path: '/_luxel/event', method: 'POST', agent: false, headers: { ...read.headers, 'accept-encoding': encoding, 'content-length': Buffer.byteLength(read.body) } }, (res) => {
      const chunks = [];
      let firstLineMs;
      let firstLineBytes;
      let bytes = 0;
      res.on('data', (chunk) => {
        const newline = chunk.indexOf(0x0a);
        if (firstLineMs === undefined && newline >= 0) {
          firstLineMs = performance.now() - started;
          firstLineBytes = bytes + newline + 1;
        }
        bytes += chunk.length;
        chunks.push(chunk);
      });
      res.on('end', () => resolve({ status: res.statusCode, parts: res.headers['x-luxel-parts'], encoding: res.headers['content-encoding'] ?? 'identity', bytes, firstLineMs, firstLineBytes, endMs: performance.now() - started, body: Buffer.concat(chunks) }));
      res.on('error', reject);
    });
    r.on('error', reject);
    r.end(read.body);
  });
}

const median = (values) => {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)];
};
const span = (values) => `${Math.round(median(values))} (${Math.round(Math.min(...values))}-${Math.round(Math.max(...values))})`;

const app = screenApp({ build: false });
const closers = [];
try {
  writeFileSync(join(app.dir, 'src', 'screens', 'rows.screen.tsx'), SCREEN);
  const built = luxel(['build'], app.dir);
  if (built.status !== 0) throw new Error(`luxel build failed:\n${built.stdout}\n${built.stderr}`);
  // The burst of repeated reads must not meet the rate limit (admission would answer them whole): a wide bucket.
  await start(app, PORTS.parts);
  await start(app, PORTS.whole, { LUXEL_PARTS: '0' });
  closers.push(await startRelay(PORTS.relayParts, PORTS.parts, LINK_4G), await startRelay(PORTS.relayWhole, PORTS.whole, LINK_4G));
  const browser = await chromium.launch();
  const reads = { parts: await capture(browser, PORTS.parts), whole: await capture(browser, PORTS.whole) };
  await browser.close();

  const results = [];
  for (const n of SIZES) {
    // Bytes: one request each, direct.
    const inParts = await repeat(PORTS.parts, reads.parts[`Read ${n}`], 'br');
    if (inParts.status !== 200 || inParts.parts !== '1' || inParts.encoding !== 'identity') throw new Error(`rows ${n}: not an uncompressed answer in parts (${inParts.status}, ${inParts.parts}, ${inParts.encoding})`);
    const line1 = inParts.body.subarray(0, inParts.firstLineBytes);
    const whole = {};
    for (const encoding of ['identity', 'gzip', 'br']) {
      const answer = await repeat(PORTS.whole, reads.whole[`Read ${n}`], encoding);
      if (answer.status !== 200 || answer.parts !== undefined) throw new Error(`rows ${n}: not a whole answer (${answer.status})`);
      whole[encoding] = { bytes: answer.bytes, encoding: answer.encoding };
    }
    const bytes = {
      line1Raw: line1.length,
      partsTotalRaw: inParts.bytes,
      line1Brotli4: brotliCompressSync(line1, { params: { [zlib.BROTLI_PARAM_QUALITY]: 4 } }).length,
      line1Gzip6: gzipSync(line1, { level: 6 }).length,
      wholeRaw: whole.identity.bytes,
      wholeGzip: whole.gzip.bytes,
      wholeGzipEncoding: whole.gzip.encoding,
      wholeBrotli: whole.br.bytes,
      wholeBrotliEncoding: whole.br.encoding,
    };
    // Times: RUNS requests each, one at a time, a pause between them so the bucket refills.
    const times = {};
    for (const [link, partsPort, wholePort] of [['loopback', PORTS.parts, PORTS.whole], ['4g', PORTS.relayParts, PORTS.relayWhole]]) {
      const firstLine = [];
      const partsEnd = [];
      const wholeEnd = [];
      const settledEnd = [];
      for (let i = 0; i < RUNS; i += 1) {
        const a = await repeat(partsPort, reads.parts[`Read ${n}`], 'br');
        if (a.parts !== '1') throw new Error(`rows ${n}, ${link}: the answer was not in parts (rate limit?)`);
        firstLine.push(a.firstLineMs);
        partsEnd.push(a.endMs);
        const b = await repeat(wholePort, reads.whole[`Read ${n}`], 'br');
        wholeEnd.push(b.endMs);
        // The same rows with nothing pending: an ordinary compressed answer, sent at once. What line 1 would
        // take if it were compressed (its compression time included).
        const c = await repeat(partsPort, reads.parts[`Settled ${n}`], 'br');
        if (c.encoding !== 'br' && n > 25) throw new Error(`rows ${n}, ${link}: the settled answer was not compressed`);
        settledEnd.push(c.endMs);
        await new Promise((r) => setTimeout(r, 300));
      }
      times[link] = { firstLineMs: firstLine, settledOnlyEndMs: settledEnd, partsEndMs: partsEnd, wholeEndMs: wholeEnd };
    }
    results.push({ rows: n, bytes, times });
  }

  console.log(`runs ${RUNS}, pending value after ${DELAY} ms, 4G link: ${LINK_4G.rttMs} ms round trip, ${Math.round((LINK_4G.downBytesPerSecond * 8) / 1024)} kbit/s down`);
  console.log('\n| Rows | Line 1, as sent (raw) | Line 1 if Brotli 4 | Line 1 if gzip 6 | Whole answer raw | Whole, Brotli 4 (sent) | Whole, gzip 6 (sent) |');
  console.log('|---|---|---|---|---|---|---|');
  for (const { rows, bytes: b } of results) console.log(`| ${rows} | ${b.line1Raw} | ${b.line1Brotli4} | ${b.line1Gzip6} | ${b.wholeRaw} | ${b.wholeBrotli} (${b.wholeBrotliEncoding}) | ${b.wholeGzip} (${b.wholeGzipEncoding}) |`);
  console.log('\n| Rows | Link | Line 1 received (raw), ms: median (min-max) | Same rows, nothing pending, Brotli: last byte | In parts, last byte | Whole (Brotli), last byte |');
  console.log('|---|---|---|---|---|---|');
  for (const { rows, times } of results) for (const link of ['loopback', '4g']) console.log(`| ${rows} | ${link} | ${span(times[link].firstLineMs)} | ${span(times[link].settledOnlyEndMs)} | ${span(times[link].partsEndMs)} | ${span(times[link].wholeEndMs)} |`);
  const out = arg('json');
  if (out) writeFileSync(out, `${JSON.stringify({ runs: RUNS, delayMs: DELAY, link: LINK_4G, results }, null, 2)}\n`);
} finally {
  for (const closer of closers) closer.close();
  for (const host of hosts) host.kill();
  app.remove();
}
