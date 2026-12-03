// Sprint 12.3 (C14): the bound of a collection of FORM ROWS (a row collection with inputs). Its rows
// are the person's draft: the browser holds them and sends them with every event that declares the
// collection as its rows input (`fields={['lines']}`); the view's load does not return them. For such
// an event the server has the list in the request itself (the decoder already refuses more rows than
// maxItems), so the count is exact and needs no load: rows received, plus the answer's inserts, minus
// its removes, step by step; over maxItems the answer is refused (HTTP 500, LUXEL-E029 in the log).
// Which collection an event carries comes from the compiled manifest (a rows input is named after its
// collection): no option of the author's.
// An event that inserts into such a collection WITHOUT carrying its rows is treated as any other list:
// the view's load is run again and the answer must match it. The load of form rows does not return
// the inserted row, so that answer is refused: an event that adds a form row declares the rows.
// The fixture (tests/fixtures/lines-app) has at most 5 lines.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { pathToFileURL } from 'node:url';
import { startHost } from '@luxel-framework/gateway';
import { PROTOCOL_VERSION } from '@luxel-framework/protocol';

const ROOT = join(import.meta.dirname, '..', '..');
const CLI = join(ROOT, 'packages', 'cli', 'dist', 'src', 'cli.js');
const TMP = join(import.meta.dirname, '.tmp-collection-bound-rows');
const EVENT = { add: 0, push: 1 };
const KEPT = Object.fromEntries(['LUXEL_VIEW_KEYS', 'LUXEL_GATEWAY_LOG', 'LINES_APP_STEPS'].map((name) => [name, process.env[name]]));

let host;
let origin;
let data;
const logged = [];
const stderrWrite = process.stderr.write.bind(process.stderr);

before(async () => {
  mkdirSync(TMP, { recursive: true });
  const root = mkdtempSync(join(TMP, 'app-'));
  cpSync(join(ROOT, 'tests', 'fixtures', 'lines-app'), root, { recursive: true });
  const run = spawnSync(process.execPath, [CLI, 'build'], { cwd: root, encoding: 'utf8' });
  assert.equal(run.status, 0, `luxel build failed:\n${run.stdout}${run.stderr}`);
  process.env.LUXEL_VIEW_KEYS = `c14:${Buffer.alloc(32, 14).toString('base64')}`;
  delete process.env.LUXEL_GATEWAY_LOG;
  process.stderr.write = (chunk, ...rest) => {
    const text = String(chunk);
    if (!text.startsWith('{"ts":')) return stderrWrite(chunk, ...rest);
    for (const line of text.split('\n')) if (line) logged.push(JSON.parse(line));
    return true;
  };
  host = await startHost(join(root, 'luxel.config.json'), 0);
  origin = `http://127.0.0.1:${host.port}`;
  data = (await import(pathToFileURL(join(root, 'server', 'bindings.mjs')).href)).data;
});

after(async () => {
  await host?.close();
  process.stderr.write = stderrWrite;
  for (const [name, value] of Object.entries(KEPT)) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
  rmSync(TMP, { recursive: true, force: true });
});

async function session() {
  const page = await fetch(`${origin}/dom/sheet`);
  assert.equal(page.status, 200);
  const cookie = (page.headers.getSetCookie()[0] ?? '').split(';')[0];
  const view = await fetch(`${origin}/_luxel/view/sheet`, { headers: { Cookie: cookie } });
  assert.equal(view.status, 200);
  return { cookie, csrf: view.headers.get('x-luxel-csrf'), state: await view.json() };
}
/** `count` rows as the browser sends them: [key, quantity], keys l1…ln. */
const rowsOf = (count) => Array.from({ length: count }, (_, i) => [`l${i + 1}`, '1']);
/** Sends an event (both are reads: no event id) with the handler doing `steps`; returns the answer and the loads it cost. */
async function send(s, index, inputs, steps) {
  process.env.LINES_APP_STEPS = steps;
  for (;;) {
    const loads = data.loads;
    const from = logged.length;
    const res = await fetch(`${origin}/_luxel/event`, {
      method: 'POST',
      headers: { Origin: origin, Cookie: s.cookie, 'X-CSRF-Token': s.csrf, Avt: s.state.viewToken, 'Content-Type': 'application/json' },
      body: JSON.stringify([PROTOCOL_VERSION, 'sheet', index, s.state.stateVersion, inputs]),
    });
    const body = await res.text();
    // A 429 is the per-address limit of anonymous events, before any handler runs: sent again when it says.
    if (res.status === 429) {
      await new Promise((r) => setTimeout(r, Number(res.headers.get('retry-after') ?? 1) * 1000));
      continue;
    }
    const errors = logged.slice(from).filter((l) => l.level === 'error' && typeof l.error === 'string').map((l) => l.error);
    return { status: res.status, body, loads: data.loads - loads, errors };
  }
}
const over = (count) =>
  `LUXEL-E029 (collection-without-limit): view sheet: "sheet.lines": collection "lines" has ${count} items; it allows at most 5 (maxItems). ` +
  'Return at most 5 items and paginate on the server, or raise the bound where it is declared: maxItems on <Collection>, or collection({ …, page: false, maxItems }) for a short, fixed list.';

test('form rows the event carries: the 6th line is refused, the 5th is answered, and no load is run (the count is on the rows received)', async () => {
  const s = await session();
  // 4 rows received + 1 insert = 5: answered (control).
  const fifth = await send(s, EVENT.add, [rowsOf(4)], '+n1');
  assert.deepEqual([fifth.status, fifth.loads, fifth.errors], [200, 0, []], fifth.body);
  // 5 rows received + 1 insert = 6: refused.
  const sixth = await send(s, EVENT.add, [rowsOf(5)], '+n1');
  assert.deepEqual([sixth.status, sixth.loads, sixth.errors], [500, 0, [over(6)]]);
  assert.doesNotMatch(sixth.body, /n1|"k":/, 'no partial answer');
  // 5 rows, one removed and one inserted: 5, answered; the insert first is 6 on the way, refused.
  const swapped = await send(s, EVENT.add, [rowsOf(5)], '-l1,+n1');
  assert.deepEqual([swapped.status, swapped.loads, swapped.errors], [200, 0, []], swapped.body);
  const early = await send(s, EVENT.add, [rowsOf(5)], '+n1,-l1');
  assert.deepEqual([early.status, early.loads, early.errors], [500, 0, [over(6)]]);
  // Two inserts onto 4: refused at 6.
  const two = await send(s, EVENT.add, [rowsOf(4)], '+n1,+n2');
  assert.deepEqual([two.status, two.errors], [500, [over(6)]]);
});

test('form rows: more rows than maxItems never reach the handler (the decoder, an older rule)', async () => {
  const s = await session();
  const answer = await send(s, EVENT.add, [rowsOf(6)], '+n1');
  assert.equal(answer.status, 400, answer.body);
  assert.deepEqual(answer.errors, []);
});

test('form rows, keys the answer and the request disagree on: what the server does today (no new rule)', async () => {
  const s = await session();
  // An insert of a key already among the rows received: the count does not grow; the server answers.
  // (The runtime does not apply an insert of a key it holds: it reads the state again. Not tested here.)
  const again = await send(s, EVENT.add, [rowsOf(5)], '+l2');
  assert.deepEqual([again.status, again.loads, again.errors], [200, 0, []], again.body);
  // A remove of a key that is not among the rows received: the count does not shrink; the server answers.
  const missing = await send(s, EVENT.add, [rowsOf(5)], '-zz');
  assert.deepEqual([missing.status, missing.loads, missing.errors], [200, 0, []], missing.body);
  // And it frees no room: a remove of a key not received, then an insert onto 5 rows, is 6.
  const none = await send(s, EVENT.add, [rowsOf(5)], '-zz,+n1');
  assert.deepEqual([none.status, none.errors], [500, [over(6)]]);
});

test('form rows the event does NOT carry: the server has no list; the load is run and does not return the inserted row, so the answer is refused', async () => {
  const s = await session();
  const answer = await send(s, EVENT.push, [], '+n1');
  assert.equal(answer.status, 500);
  assert.equal(answer.loads, 1);
  assert.equal(answer.errors.length, 1);
  assert.match(answer.errors[0], /^LUXEL-E029 \(collection-without-limit\): view sheet: the answer does not match collection "lines" as the view's load gives it after the event: 1 item\(s\) it inserts are not in the list, 0 item\(s\) it removes are still in it\. /);
  // A remove alone grows nothing and costs no load.
  const remove = await send(s, EVENT.push, [], '-l1');
  assert.deepEqual([remove.status, remove.loads, remove.errors], [200, 0, []], remove.body);
});
