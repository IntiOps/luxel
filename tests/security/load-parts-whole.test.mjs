// ADR-073 amendment 2, on real luxel-hosts without a browser: the whole answers of a page whose load gives
// pending values, when a value fails, when the client leaves, and when the page budget has no room for the module.
//
//   F1/F6  a pending value that rejects, in every whole pass (`?whole`, a state read, LUXEL_PARTS=0, a budget with no
//          room): a generic 500 with no message and no stack, and the host keeps answering (before the fix, a
//          rejection left without a handler ended the process when a settled value of the same load was refused)
//   F3     a whole document whose client leaves: the load's `ctx.signal` aborts
//   F4     a page budget with no room for the module: the load runs twice for the first request that finds it out
//          and once for every request after it
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { request } from 'node:http';
import { createServer } from 'node:net';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { luxel } from '../helpers/run-child.mjs';
import { HOST, screenApp } from '../helpers/screen-app.mjs';

const screenOf = (title, imports, values) => `import { anyone, collection, screen, text } from '@luxel-framework/server/screen';
import { Collection, Text, View } from '@luxel-framework/ui';
${imports}
// The collection makes the page load the collection module, as the fixture's heaviest page does.
const s = screen({ state: { line: text(), total: text(), rows: collection({ key: 'id', fields: { label: text() } }) } });
const mark = (word: string) => appendFileSync(process.env.LUXEL_TEST_MARK as string, word + '\\n');
export default s.define({
  subject: 'none',
  load: s.load(anyone(), async (ctx) => {
    mark('${title}:load');
    return ctx.snapshot(1, ${values});
  }),
  events: {},
  view: ({ state }) => (
    <View title="${title}" dataClass="public">
      <Text id="line" bind={state.line} />
      <Text id="total" bind={state.total} />
      <Collection bind={state.rows} maxItems={5} label="Rows">
        {(row) => <Text>{row.label}</Text>}
      </Collection>
    </View>
  ),
});
`;
const FS = `import { appendFileSync } from 'node:fs';`;
// A pending value that fails with a text nobody outside may read.
const BROKEN = screenOf('broken', FS, `{ line: 'settled', rows: [], total: () => Promise.reject(new Error('secret-detail of the source')) }`);
// The same, with a settled value the framework refuses after the function in the same snapshot (finding F1).
const REFUSED = screenOf('refused', FS, `{ total: () => Promise.reject(new Error('secret-detail of the source')), line: 42 as unknown as string, rows: [] }`);
// A pending value that never settles and says when its signal aborts.
const SLOW = screenOf('slow', FS, `{ line: 'settled', rows: [], total: () => new Promise<string>(() => { ctx.signal.addEventListener('abort', () => mark('slow:aborted')); }) }`);
const COUNTED = screenOf('counted', FS, `{ line: 'settled', rows: [], total: () => 'later' }`);
// The same page with every value settled: its load declares no pending value (LUXEL-W006 is not for it).
const PLAIN = screenOf('plain', FS, `{ line: 'settled', rows: [], total: 'now' }`);

// 0.5.0 (amendment 4): the same pending value given by name, imported from a file of the app, and read from where
// nothing in the bundle says it is a function (an element of a list).
const NAMED = screenOf('named', `${FS}\nconst laterTotal = () => 'later by name';`, `{ line: 'settled', rows: [], total: laterTotal }`);
const IMPORTED = screenOf('imported', `${FS}\nimport { importedTotal } from '../../server/slow-total.mjs';`, `{ line: 'settled', rows: [], total: importedTotal }`);
const SLOW_TOTAL = `export const importedTotal = () => 'later, imported';\n`;
const OPAQUE = screenOf('opaque', `${FS}\nconst sources: (() => string)[] = [() => 'later, opaque'];`, `{ line: 'settled', rows: [], total: sources[0] as () => string }`);

const freePort = () =>
  new Promise((resolve) => {
    const probe = createServer();
    probe.listen(0, '127.0.0.1', () => {
      const { port } = probe.address();
      probe.close(() => resolve(port));
    });
  });
async function build(budget) {
  const app = screenApp({ build: false });
  for (const [name, text] of Object.entries({ broken: BROKEN, refused: REFUSED, slow: SLOW, counted: COUNTED, plain: PLAIN, named: NAMED, imported: IMPORTED, opaque: OPAQUE })) writeFileSync(join(app.dir, 'src', 'screens', `${name}.screen.tsx`), text);
  writeFileSync(join(app.dir, 'server', 'slow-total.mjs'), SLOW_TOTAL);
  if (budget !== undefined) {
    const file = join(app.dir, 'luxel.config.ts');
    const config = readFileSync(file, 'utf8');
    assert.match(config, /jsBudgetKiB: [0-9.]+,/);
    writeFileSync(file, config.replace(/jsBudgetKiB: [0-9.]+,/, `jsBudgetKiB: ${budget},`));
  }
  const built = await luxel(['build'], app.dir);
  assert.equal(built.status, 0, `${built.stdout}\n${built.stderr}`);
  return app;
}
const running = [];
async function start(app, extra = {}) {
  const port = await freePort();
  const { LUXEL_ENV: _unset, ...env } = process.env;
  const marks = join(app.dir, `marks-${port}.txt`);
  writeFileSync(marks, '');
  const child = spawn(process.execPath, [HOST, join(app.dir, 'luxel.config.json')], {
    cwd: app.dir,
    env: { ...env, PORT: String(port), LUXEL_VIEW_KEYS: `load:${randomBytes(32).toString('base64')}`, LUXEL_GATEWAY_LOG: '0', LUXEL_TEST_MARK: marks, ...extra },
    stdio: ['ignore', 'ignore', 'ignore'],
  });
  const host = { origin: `http://127.0.0.1:${port}`, port, child, exited: false, marks: () => readFileSync(marks, 'utf8').split('\n').filter(Boolean) };
  child.once('exit', () => (host.exited = true));
  running.push(child);
  for (let i = 0; i < 300; i += 1) {
    try {
      if ((await fetch(`${host.origin}/healthz`)).ok) return host;
    } catch {}
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error('host did not start');
}

let app;
let tightApp;
let main;
let off;
let tight;
before(async () => {
  app = await build();
  tightApp = await build(9);
  main = await start(app);
  off = await start(app, { LUXEL_PARTS: '0' });
  tight = await start(tightApp);
});
after(() => {
  for (const child of running) child.kill();
  app?.remove();
  tightApp?.remove();
});

const alive = async (host) => !host.exited && (await fetch(`${host.origin}/healthz`)).ok;
const generic = async (response, what) => {
  const body = await response.text();
  assert.equal(response.status, 500, what);
  assert.doesNotMatch(body, /secret-detail|of the source|\bat \S+ \(|node:|\.js:\d+/, `${what}: no message, no stack`);
  assert.equal(response.headers.get('cache-control'), 'no-store', what);
};
/** The session cookie and the tokens a document of the host delivers. */
async function session(host) {
  const response = await fetch(`${host.origin}/dom/counted?whole`);
  await response.text();
  return (response.headers.getSetCookie?.() ?? []).map((value) => value.split(';')[0]).join('; ');
}
const api = (host) => ({ Origin: host.origin, 'Sec-Fetch-Site': 'same-origin', 'Sec-Fetch-Mode': 'cors', 'Sec-Fetch-Dest': 'empty' });

test('ADR-073 amendment 2 (F1, F6): a pending value that rejects, in every whole pass: a generic 500, no message, no stack, and the host keeps answering', async () => {
  for (const view of ['broken', 'refused']) {
    const passes = [
      ['the mark `?whole`', main, () => fetch(`${main.origin}/dom/${view}?whole`)],
      ['a state read', main, async () => fetch(`${main.origin}/_luxel/view/${view}`, { headers: { ...api(main), Cookie: await session(main) } })],
      ['LUXEL_PARTS=0', off, () => fetch(`${off.origin}/dom/${view}`)],
      ['a page budget with no room for the module', tight, () => fetch(`${tight.origin}/dom/${view}`)],
    ];
    for (const [name, host, ask] of passes) {
      await generic(await ask(), `${view}, ${name}`);
      // A rejection nobody handled would end the process on a later turn of the loop.
      await new Promise((r) => setTimeout(r, 150));
      assert.equal(await alive(host), true, `${view}, ${name}: the host is still up`);
    }
  }
  // The document that holds the value does not call it: it answers (control), unless a settled value is refused.
  assert.equal((await fetch(`${main.origin}/dom/broken`)).status, 200);
  await generic(await fetch(`${main.origin}/dom/refused`), 'refused, the document');
  assert.equal(await alive(main), true);
});

test('ADR-073 amendment 2 (F3): a whole document whose client leaves aborts the load\'s signal (control: while the client waits, it is not aborted)', async () => {
  const leave = (host, path) =>
    new Promise((resolve) => {
      const req = request(`${host.origin}${path}`, () => undefined);
      req.on('error', () => undefined);
      req.end();
      setTimeout(() => {
        const before = host.marks().filter((line) => line === 'slow:aborted').length;
        req.destroy();
        resolve(before);
      }, 400);
    });
  for (const [name, host, path] of [['`?whole`', main, '/dom/slow?whole'], ['LUXEL_PARTS=0', off, '/dom/slow']]) {
    const before = await leave(host, path);
    assert.ok(host.marks().includes('slow:load'), name);
    let aborted = false;
    for (let i = 0; i < 40 && !aborted; i += 1) {
      await new Promise((r) => setTimeout(r, 50));
      aborted = host.marks().filter((line) => line === 'slow:aborted').length > before;
    }
    assert.equal(before, 0, `${name}: not aborted while the client waited`);
    assert.equal(aborted, true, `${name}: aborted when the client left (well before LUXEL_PARTS_TOTAL_MS)`);
  }
});

test('ADR-073 amendment 2 (F4): with no room for the module, the load runs twice for the first request of the page and once for each one after', async () => {
  const loads = () => tight.marks().filter((line) => line === 'counted:load').length;
  assert.ok(existsSync(join(tightApp.dir, 'luxel.config.json')));
  const first = await fetch(`${tight.origin}/dom/counted`);
  const html = await first.text();
  assert.equal(first.status, 200, html.slice(0, 300));
  assert.ok(html.includes('later') && !html.includes('luxel-load') && !html.includes('http-equiv'), 'answered whole: every value, no button, no refresh');
  assert.equal(loads(), 2, 'the request that finds it out');
  for (let i = 0; i < 3; i += 1) await (await fetch(`${tight.origin}/dom/counted`)).text();
  assert.equal(loads(), 5, 'one load per request from then on');
  // Control: with room, the document holds the value and its load runs once.
  const held = await (await fetch(`${main.origin}/dom/counted`)).text();
  assert.ok(held.includes('luxel-load') && !held.includes('later'));
});

test('ADR-073 amendments 2 (F4) and 3: `luxel check` warns (LUXEL-W006, never an error) when a page whose load declares a pending value has no room for the module; it says nothing with room, nor for a page of the same size whose load declares none', async () => {
  const tightCheck = await luxel(['check', '--json'], tightApp.dir);
  assert.equal(tightCheck.status, 0, tightCheck.stdout.slice(0, 400) + tightCheck.stderr);
  const warned = JSON.parse(tightCheck.stdout).diagnostics.filter((d) => d.code === 'LUXEL-W006');
  assert.ok(warned.length >= 1 && warned.every((d) => d.severity === 'warning'));
  assert.ok(warned.some((d) => /Page "counted" \(dom\) has no room in jsBudgetKiB \(9 KiB\) for the module "late" \(\d+ B Brotli/.test(d.message)), JSON.stringify(warned[0]));
  assert.match(warned[0].suggestion, /raise jsBudgetKiB to at least 9\.35/);
  // A static view (no pending value possible) and a page with room are not warned about.
  assert.ok(!warned.some((d) => /Page "login"/.test(d.message)));
  // Amendment 3 (owner, 2026-12-23): only the views whose load gives a function. `plain` loads the same modules
  // as `counted` and has no more room, and so do the fixture's own pages: none of them is warned about.
  const pagesWarned = [...new Set(warned.map((d) => /^Page "([^"]+)"/.exec(d.message)?.[1]))].sort();
  // 0.5.0: read from the shape of what the load gives (the bundle's syntax tree), so a function given by name
  // (`named`) and one imported from a file of the app (`imported`) are seen like one written in place.
  assert.deepEqual(pagesWarned, ['broken', 'counted', 'imported', 'named', 'refused', 'slow']);
  const tightPages = JSON.parse(tightCheck.stdout).pages;
  const bytes = (page) => tightPages.find((p) => p.page === page && p.variant === 'dom')?.executableBrotli;
  assert.ok(bytes('plain') > 0 && bytes('plain') === bytes('counted'), 'the control page is as close to the budget as the warned one');
  const roomy = await luxel(['check', '--json'], app.dir);
  assert.equal(roomy.status, 0);
  assert.deepEqual(JSON.parse(roomy.stdout).diagnostics.filter((d) => d.code === 'LUXEL-W006'), []);
});

test('LUXEL-W006 (0.5.0): a pending value nothing in the bundle shows is not warned about, and the host still finds it: the page is answered whole', async () => {
  const warned = JSON.parse((await luxel(['check', '--json'], tightApp.dir)).stdout).diagnostics.filter((d) => d.code === 'LUXEL-W006');
  assert.ok(!warned.some((d) => /Page "opaque"/.test(d.message)), 'not guessed');
  for (const [page, value] of [['opaque', 'later, opaque'], ['named', 'later by name'], ['imported', 'later, imported']]) {
    const html = await (await fetch(`${tight.origin}/dom/${page}`)).text();
    assert.ok(html.includes(value) && !html.includes('luxel-load'), `${page}: with no room it is answered whole`);
    const held = await (await fetch(`${main.origin}/dom/${page}`)).text();
    assert.ok(held.includes('luxel-load') && !held.includes(value), `${page}: with room its value is pending`);
  }
});
