// SEC-WIRE (Sprint 6): fuzzing of the VSA 0.6 compact wire and of the projector.
//   1. requests: mutations of valid compact requests never crash the gateway's decoder, and
//      whatever it accepts respects the manifest (event index, input count, maxLength, plain text);
//   2. answers: random and mutated answers never crash the runtime's decoder, and whatever it
//      accepts names known zones, carries plain text only (messages composed and checked) and
//      valid statuses and item keys;
//   3. the runtime's compact state checker gives the same verdict as the reference validator on
//      random states (it replaced it in the browser, ADR-016);
//   4. the live gateway: random compact bodies never cause a 500 or a charge;
//   5. marker injection: values carrying slot markers, placeholders, script and comment closers
//      never add a marker, an element or a placeholder to a filled page (one pass).
// Deterministic generators (seeded): a failure can be replayed.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import {
  checkDynamicState,
  decodeEventAnswer,
  decodeEventRequest,
  plainTextProblem,
  PROTOCOL_VERSION,
  readRequestHead,
  validateDynamicState,
} from '@luxel-framework/protocol';
import { buildApp, compileProjection, fillProjection, readHostConfig, renderBootPage } from '@luxel-framework/gateway';
import pg from '../../examples/node_modules/pg/lib/index.js';

const ROOT = join(import.meta.dirname, '..', '..');
const APP = join(ROOT, 'examples', '03-luxel');
const config = JSON.parse(readFileSync(join(APP, 'luxel.config.json'), 'utf8'));
const manifestOf = (id) => JSON.parse(readFileSync(join(APP, config.views[id].manifest), 'utf8').replace(/"asset:([^"]+?)(\.[a-z]+)"/g, '"/_luxel/a/$1.000000000000$2"'));
const TRANSFER = manifestOf('secure-transfer');
const DEVICES = manifestOf('device-panel');
const TOKEN = 'v2.k.tpa0dx.tpa12x.iuyy70P3ASdyCzEPKTjLYQ';

let seed = 0x6a5e;
const rnd = (n) => {
  seed = (seed * 1103515245 + 12345) & 0x7fffffff;
  return seed % n;
};
const pick = (list) => list[rnd(list.length)];
const ATOMS = ['', 'a', 'd07', 'D07', '0.6.0', '0.5.0', '1.0.0', 'secure-transfer', 'device-panel', 'login', 'transfer.submit', '<b>x</b>', '<img src=x onerror=1>', '‮', '\u0000', '__proto__', 'constructor', 'x'.repeat(600), '€'.repeat(90), '1.00', '-1', TOKEN, 'v1.bad', '{{luxel:runtime}}', ' data-s="3"', '</script>', '$&'];
const VALUES = () => [pick(ATOMS), rnd(1000) - 10, 2 ** 53, -0.5, true, false, null, [], {}, [pick(ATOMS)], { k: pick(ATOMS) }, { __proto__: { polluted: 1 } }];
const value = () => pick(VALUES());

function mutate(base) {
  const copy = structuredClone(base);
  const op = rnd(6);
  if (op === 0 && Array.isArray(copy)) copy[rnd(copy.length)] = value();
  else if (op === 1 && Array.isArray(copy)) copy.push(value());
  else if (op === 2 && Array.isArray(copy)) copy.splice(rnd(copy.length), 1);
  // Sprint 9 (VSA 0.8): the inputs are at [5] (the view token left the body for a header).
  else if (op === 3 && Array.isArray(copy) && Array.isArray(copy[5])) copy[5][rnd(Math.max(1, copy[5].length))] = value();
  else if (op === 4) return value();
  else if (Array.isArray(copy)) copy[rnd(copy.length)] = pick(ATOMS);
  return copy;
}

test('SEC-WIRE fuzz: compact requests never crash the gateway decoder; accepted ones respect the manifest', () => {
  const bases = [
    // Sprint 7: valid requests use the current protocol version (VSA 0.7.0).
    // Sprint 9 (VSA 0.8, ADR-042; encoding only): the token is the Avt header (0.8.1; X-Luxel-View in 0.8.0), passed below.
    [PROTOCOL_VERSION, 'secure-transfer', 0, 'UYxlmyqh64e3Hycwz5NSjA', 3, ['Ana', '1.00']],
    [PROTOCOL_VERSION, 'device-panel', 0, 'UYxlmyqh64e3Hycwz5NSjA', 3, [], 'd07'],
    [PROTOCOL_VERSION, 'device-panel', 1, 'UYxlmyqh64e3Hycwz5NSjA', 3, []],
  ];
  let accepted = 0;
  for (let i = 0; i < 4000; i += 1) {
    const input = mutate(pick(bases));
    const head = readRequestHead(input);
    if (!head.ok) continue;
    const manifest = head.value.viewId === 'secure-transfer' ? TRANSFER : head.value.viewId === 'device-panel' ? DEVICES : null;
    if (!manifest) continue;
    const decoded = decodeEventRequest(head.value, manifest, TOKEN);
    if (!decoded.ok) continue;
    accepted += 1;
    const event = manifest.events.find((e) => e.event === decoded.value.event);
    assert.ok(event, 'a known event');
    assert.deepEqual(Object.keys(decoded.value.payload), event.fields.map((f) => f.name), 'exactly the declared inputs');
    for (const [name, v] of Object.entries(decoded.value.payload)) {
      const max = manifest.zones.find((z) => z.zoneId === name)?.input?.maxLength;
      assert.equal(typeof v, 'string');
      assert.ok(v.length <= max, `${name} within maxLength`);
      assert.equal(plainTextProblem(v, max), null, 'plain text');
    }
    assert.equal(decoded.value.param !== undefined, Boolean(event.param), 'param iff declared');
  }
  assert.ok(accepted > 0, 'some mutations are valid requests');
});

test('SEC-WIRE fuzz: answers never crash the runtime decoder; accepted ones carry plain text for known zones only', () => {
  const view = { viewId: 'secure-transfer', addresses: TRANSFER.addresses, texts: TRANSFER.texts, zones: new Set(TRANSFER.zones.map((z) => z.zoneId)) };
  const devices = { viewId: 'device-panel', addresses: DEVICES.addresses, texts: DEVICES.texts, zones: new Set(DEVICES.zones.map((z) => z.zoneId)) };
  const bases = [
    [4, [[0, { t: '$1.00' }], [4, { s: 's', t: [0, '$1.00', 'Ana', '$2.00', 'TX-1'] }]], { t: TOKEN }],
    [5, [[1, 'd07', { t: [2, 'DEV-07', 'Cusco', 'En línea'] }], [4]]],
    { e: 'STATE_CONFLICT', m: 'x', r: 'refresh', v: 3 },
  ];
  const stateMutations = () => pick([{ t: pick(ATOMS) }, { t: [rnd(12), pick(ATOMS), pick(ATOMS)] }, { s: pick(['i', 'p', 'e', 's', 'success', '']) }, { d: value() }, { l: [{ k: pick(ATOMS), t: pick(ATOMS) }] }, { z: 1 }, value()]);
  let accepted = 0;
  for (let i = 0; i < 4000; i += 1) {
    const base = structuredClone(pick(bases));
    let answer = mutate(base);
    if (rnd(2) === 0 && Array.isArray(answer) && Array.isArray(answer[1])) answer[1].push([rnd(9) - 1, stateMutations()]);
    if (rnd(5) === 0) answer = JSON.parse(JSON.stringify(answer ?? null));
    const target = rnd(2) === 0 ? view : devices;
    const decoded = decodeEventAnswer(target, answer, 'UYxlmyqh64e3Hycwz5NSjA');
    if (!decoded.ok) continue;
    accepted += 1;
    if (decoded.value.kind === 'error') continue;
    for (const op of decoded.value.response.delta.ops) {
      assert.ok(target.zones.has(op.zoneId), 'a known zone');
      const texts = op.op === 'set' ? [op.state.text, ...(op.state.items ?? []).map((it) => it.text)] : op.op === 'item' ? [op.state.text] : [];
      for (const t of texts.filter((x) => x !== undefined)) assert.equal(plainTextProblem(t), null, `plain text: ${JSON.stringify(t)}`);
      if (op.op === 'set' && op.state.status) assert.ok(['idle', 'processing', 'error', 'success'].includes(op.state.status));
    }
  }
  assert.ok(accepted > 0);
});

test('SEC-WIRE fuzz: the runtime\'s compact state checker agrees with the reference validator', () => {
  const zoneStates = () => pick([{ text: pick(ATOMS) }, { value: pick(ATOMS) }, { disabled: value() }, { status: pick(['idle', 'processing', 'error', 'success', 'done']) }, { amountCents: value() }, { overlay: pick(ATOMS) }, { items: [{ key: pick(ATOMS), text: pick(ATOMS) }] }, { items: [{ key: 'd01' }, { key: 'd01', text: 'x' }] }, { items: value() }, {}, { extra: 1 }, value()]);
  let disagreements = 0;
  for (let i = 0; i < 6000; i += 1) {
    const state = { vsa: pick(['0.6.0', '0.6', 6]), type: pick(['DynamicState', 'Delta']), viewId: pick(['secure-transfer', 'X', '']), stateVersion: pick([0, 3, -1, 1.5, '3']), viewToken: pick([TOKEN, 'short', 7]), zones: { [pick(['balance', 'result', '__proto__', 'Bad'])]: zoneStates(), ...(rnd(2) ? { other: zoneStates() } : {}) } };
    if (rnd(8) === 0) state.extra = true;
    if (rnd(8) === 0) delete state[pick(Object.keys(state))];
    const a = checkDynamicState(state).ok;
    const b = validateDynamicState(state).ok;
    if (a !== b) disagreements += 1;
    assert.equal(a, b, `disagreement on ${JSON.stringify(state).slice(0, 300)}`);
  }
  assert.equal(disagreements, 0);
});

/* ── the live gateway ─────────────────────────────────────────────── */

const DATABASE_URL = process.env.DATABASE_URL ?? 'postgres://luxel:luxel_local_dev@127.0.0.1:54329/luxel';
const PORT = 9641;
const ORIGIN = `http://localhost:${PORT}`;
const SCHEMA = `wirefuzz_${Date.now().toString(36)}`;
let child;
let db;

before(async () => {
  db = new pg.Client({ connectionString: DATABASE_URL });
  await db.connect();
  child = spawn(process.execPath, [join(ROOT, 'tests/security/hosts/gateway-host.mjs')], {
    cwd: join(ROOT, 'examples'),
    env: { ...process.env, PORT: String(PORT), DATABASE_URL, LUXEL_PG_SCHEMA: SCHEMA, LUXEL_PG_POOL: '4', LUXEL_VIEW_KEYS: `wf:${randomBytes(32).toString('base64')}`, LOGIN_LATENCY_MS: '0', TRANSFER_LATENCY_MS: '0' },
    stdio: ['ignore', 'ignore', 'inherit'],
  });
  for (let i = 0; i < 150; i += 1) {
    try {
      if ((await fetch(`${ORIGIN}/api/session`)).ok) return;
    } catch {}
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error('gateway host did not start');
});

after(async () => {
  child?.kill();
  await db.query(`DROP SCHEMA IF EXISTS ${SCHEMA} CASCADE`);
  await db.end();
});

test('SEC-WIRE fuzz (live gateway): random compact bodies never cause a 500 or a charge', async () => {
  const first = await fetch(`${ORIGIN}/api/session`);
  const anonymous = (first.headers.getSetCookie()[0] ?? '').split(';')[0];
  const { csrfToken } = await first.json();
  const login = await fetch(`${ORIGIN}/api/login`, { method: 'POST', headers: { Origin: ORIGIN, Cookie: anonymous, 'X-CSRF-Token': csrfToken, 'Content-Type': 'application/json' }, body: JSON.stringify({ username: 'demo', password: 'luxel-demo' }) });
  const cookie = (login.headers.getSetCookie()[0] ?? '').split(';')[0];
  const csrf = (await login.json()).csrfToken;
  const state = await (await fetch(`${ORIGIN}/_luxel/view/secure-transfer`, { headers: { Cookie: cookie } })).json();
  // Sprint 9 (VSA 0.8; encoding only): the view token in the Avt header (0.8.1; X-Luxel-View in 0.8.0).
  const base = [PROTOCOL_VERSION, 'secure-transfer', 0, 'UYxlmyqh64e3Hycwz5NSjA', state.stateVersion, ['Ana', 'abc']];
  const statuses = new Map();
  for (let i = 0; i < 300; i += 1) {
    const body = rnd(10) === 0 ? pick(['{', '[', 'null', '"x"', '[1,2,3]', '{"vsa":"0.5.0"}', 'x'.repeat(20000)]) : JSON.stringify(mutate(base));
    const response = await fetch(`${ORIGIN}/_luxel/event`, { method: 'POST', headers: { Cookie: cookie, Origin: ORIGIN, 'X-CSRF-Token': csrf, 'Avt': state.viewToken, 'Content-Type': 'application/json' }, body });
    await response.text();
    statuses.set(response.status, (statuses.get(response.status) ?? 0) + 1);
    assert.notEqual(response.status, 500, `500 for ${body.slice(0, 200)}`);
    if (response.status === 429) await new Promise((r) => setTimeout(r, 120));
  }
  const { rows } = await db.query(`SELECT count(*)::int AS n FROM ${SCHEMA}.luxel_movements`).catch(() => ({ rows: [{ n: 0 }] }));
  assert.equal(rows[0].n, 0, 'no charge');
  console.log(`live fuzz statuses ${JSON.stringify(Object.fromEntries(statuses))}`);
});

/* ── marker injection (projector, one pass) ───────────────────────── */

test('SEC-WIRE: marker injection never adds a slot, a placeholder or an element to a filled page', () => {
  const asset = (name) => readFileSync(join(APP, config.assets[name]), 'utf8');
  const { config: hostConfig, dir } = readHostConfig(join(APP, 'luxel.config.json'));
  const app = buildApp(hostConfig, dir);
  const MARKERS = [' data-s="0"', 'data-s="1" data-zone="x"', '"><p data-s="2">', '{{luxel:runtime}}', '{{luxel:context}}{{luxel:styles}}', '</script><script>alert(1)</script>', '<!--', '-->', ']]>', '</output><output data-s="9">', '$& $` $\'', '  ', '&lt;p data-s=&quot;0&quot;&gt;'];
  for (const view of ['secure-transfer', 'device-panel']) {
    const template = asset(`${view}.html`);
    const map = JSON.parse(asset(`${view}.slots.json`));
    const projection = compileProjection(template, map);
    // Markers and elements are counted INSIDE tags: a value shown as text may contain the
    // characters of a marker, but with < and > escaped it can never become an attribute or a tag.
    const inTags = (html, re) => (html.match(/<[^<>]*>/g) ?? []).filter((tag) => re.test(tag)).length;
    const markers = inTags(template, /\sdata-s="/);
    const elements = (template.match(/<[a-z]/g) ?? []).length;
    for (const marker of MARKERS) {
      // Grammar-valid values only reach the projector: plain text (the markup ones are refused before it).
      const text = plainTextProblem(marker) ? marker.replace(/</g, '‹') : marker;
      const zones = {};
      for (const slot of map.slots) {
        if (slot.kind === 'text') zones[slot.zone] = { text };
        if (slot.kind === 'status') zones[slot.zone] = { status: 'success', text };
        // 2026-12-09 P0.2: The restart collection permits only one item.
        if (slot.kind === 'collection') zones[slot.zone] = { items: ['d01', 'd02'].slice(0, Math.min(2, slot.maxItems)).map((key) => ({ key, text })) };
      }
      const html = fillProjection(projection, { vsa: '0.6.0', type: 'DynamicState', viewId: view, stateVersion: 1, viewToken: TOKEN, zones }, 'S_ev6cFqmvU8bxQFHq_E-nFhkTRxrLfm2JGGhmVbX9w', 'luxel-resume');
      const [page, resume] = html.split('<script type="application/json"');
      assert.equal(inTags(page, /\sdata-s="/), markers, `${view}: no slot marker added by ${JSON.stringify(marker)}`);
      const added = (page.match(/<[a-z]/g) ?? []).length - elements;
      // Sprint 7: each collection also carries its compiled, inert <template> and the empty item
      // inside it (the runtime clones it); both are static, the same for every user.
      // 2026-12-09 P0.2: Count the template, its empty item and the items permitted by the slot map.
      const expectedAdded = map.slots.filter((s) => s.kind === 'status').length +
        map.slots.filter((s) => s.kind === 'collection').reduce((total, slot) => total + 2 + Math.min(2, slot.maxItems), 0);
      assert.equal(added, expectedAdded, `${view}: only the status message and the items are elements (${JSON.stringify(marker)})`);
      assert.doesNotMatch(resume, /<\/script>[\s\S]*<\/script>/, 'the resume block closes once');
      assert.doesNotThrow(() => JSON.parse(/>([\s\S]*)<\/script>$/.exec(resume)[1]));
      // The page is assembled in one pass: a placeholder in user text stays text, every real
      // placeholder is filled exactly once (modules, inline CSS, one document, one context).
      const doc = renderBootPage(app, hostConfig, view, 'dom', new Map([[view, html]])).html;
      assert.equal((doc.match(/<!doctype html>/g) ?? []).length, 1);
      assert.equal((doc.match(/<script type="module" src=/g) ?? []).length, view === 'device-panel' ? 2 : 1, `modules inserted once (${JSON.stringify(marker)})`);
      // 0.6.0 (ADR-078): the page CSS and the two constant styles of the link for a start that fails, each once.
      assert.equal((doc.match(/<style>/g) ?? []).length, 3);
      assert.equal(doc.split('<style>@keyframes luxel-phase').length - 1, 1);
      assert.equal(doc.split('<noscript><style>').length - 1, 1);
      assert.equal((doc.match(/<div data-luxel-context /g) ?? []).length, 1);
    }
  }
});
